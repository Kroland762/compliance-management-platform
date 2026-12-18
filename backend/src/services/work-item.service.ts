import { Op, type WhereOptions } from 'sequelize';
import {
  AssessmentAuditor,
  AssessmentAsset,
  EvaluationAsset,
  EvaluationWorkflowStatus,
  QuestionItem,
  RemediationAction,
  RemediationActionStatus,
  RiskLifecycleStatus,
  RiskRecord,
  VerificationStatus,
} from '../models';
import objectAccessService from './object-access.service';

type RequestUser = NonNullable<Express.Request['user']>;

class WorkItemService {
  private async filters(user: RequestUser) {
    const auditorAssignments = await AssessmentAuditor.findAll({
      where: { auditorUserId: user.userId },
      attributes: ['taskId'],
      raw: true,
    });
    const auditorTaskIds = auditorAssignments.map((item: any) => item.taskId);
    const reviewTaskWhere = { taskId: { [Op.in]: auditorTaskIds } };

    const fillWhere = {
      assignedTo: user.userId,
      workflowStatus: { [Op.in]: [
        EvaluationWorkflowStatus.PENDING,
        EvaluationWorkflowStatus.IN_PROGRESS,
        EvaluationWorkflowStatus.RETURNED,
      ] },
    };
    const reviewWhere = {
      ...reviewTaskWhere,
      workflowStatus: EvaluationWorkflowStatus.SUBMITTED,
      [Op.or]: [{ reviewClaimedBy: null }, { reviewClaimedBy: user.userId }],
    };
    const remediateWhere = {
      ownerUserId: user.userId,
      status: { [Op.in]: [RemediationActionStatus.NOT_STARTED, RemediationActionStatus.IN_PROGRESS] },
    };

    return { auditorTaskIds, fillWhere, reviewWhere, remediateWhere };
  }

  async counts(user: RequestUser) {
    const { auditorTaskIds, fillWhere, reviewWhere, remediateWhere } = await this.filters(user);
    const [fill, review, remediate, { visibleVerificationActions, riskConfirm }] = await Promise.all([
      QuestionItem.count({ where: fillWhere }),
      QuestionItem.count({ where: reviewWhere }),
      RemediationAction.count({ where: remediateWhere }),
      this.reviewerQueues(user, auditorTaskIds),
    ]);
    return { fill, review, remediate, verify: visibleVerificationActions.length, riskConfirm: riskConfirm.length };
  }

  private async reviewerQueues(user: RequestUser, auditorTaskIds: string[],
    module?: { confirm?: boolean; verify?: boolean; actionScope: WhereOptions }) {
    const [candidateActions, riskConfirmationCandidates] = await Promise.all([
      module && !module.verify ? [] : RemediationAction.findAll({
        where: { status: RemediationActionStatus.PENDING_VERIFICATION, ...(module && { [Op.and]: [module.actionScope] }) },
        include: [
          {
            association: 'riskLinks',
            where: { verificationStatus: VerificationStatus.PENDING },
            required: false,
            include: [{ association: 'risk', attributes: ['id', 'code', 'title', 'taskId', 'reviewerUserId', 'creationMode'],
              ...(module && { where: await objectAccessService.riskScope(user), required: true }) }],
          },
          {
            association: 'findingLinks',
            where: { verificationStatus: VerificationStatus.PENDING },
            required: false,
            include: [{ association: 'finding', attributes: ['id', 'code', 'title', 'taskId'] }],
          },
        ],
        order: [['submittedAt', 'ASC']],
      }),
      module && !module.confirm ? [] : RiskRecord.findAll({
        ...(module && { attributes: ['id', 'taskId', 'reviewerUserId', 'code', 'title', 'discoverySource'] }),
        where: {
          status: RiskLifecycleStatus.PENDING_CONFIRMATION,
          [Op.and]: [await objectAccessService.riskScope(user, 'confirm'),
            ...(module ? [await objectAccessService.riskScope(user)] : [])],
        },
        order: [['identifiedAt', 'ASC']],
      }),
    ]);

    const confirmAll = user.isGlobalAdmin || user.permissionScopes?.risks?.confirm === 'all';
    const riskConfirm = riskConfirmationCandidates.filter((risk) => confirmAll
      || (risk.taskId === null ? risk.reviewerUserId === user.userId : auditorTaskIds.includes(risk.taskId)));

    const visibleVerificationActions: Record<string, unknown>[] = [];
    for (const action of candidateActions) {
      if (action.ownerUserId === user.userId) continue;
      const json: any = action.toJSON();
      const riskLinks = (json.riskLinks || []).filter((link: any) =>
        (link.risk?.taskId && auditorTaskIds.includes(link.risk.taskId))
        || (!link.risk?.taskId && link.risk?.reviewerUserId === user.userId));
      const findingLinks = (json.findingLinks || []).filter((link: any) => auditorTaskIds.includes(link.finding?.taskId));
      if (riskLinks.length || findingLinks.length) {
        visibleVerificationActions.push({ ...json, riskLinks, findingLinks });
      }
    }

    return { visibleVerificationActions, riskConfirm };
  }

  async riskItems(user: RequestUser) {
    const { auditorTaskIds, remediateWhere } = await this.filters(user);
    const readActions = user.permissions.remediation_actions?.includes('read');
    const readRisks = user.permissions.risks?.includes('read');
    const verify = readActions && (user.permissions.risks?.includes('verify') || user.permissions.remediation_actions?.includes('verify'));
    const confirm = readRisks && user.permissions.risks?.includes('confirm');
    const actionScope = readActions ? await objectAccessService.remediationScope(user) : {};
    const [remediate, reviews] = await Promise.all([
      readActions ? RemediationAction.findAll({
        where: { [Op.and]: [actionScope, remediateWhere] },
        attributes: ['id', 'code', 'title', 'dueDate', 'status'],
        include: [{ association: 'riskLinks', required: true, attributes: [] }],
        order: [['dueDate', 'ASC']],
      }) : [],
      this.reviewerQueues(user, auditorTaskIds, { confirm, verify, actionScope }),
    ]);
    const riskConfirm = reviews.riskConfirm;
    const verifyItems = reviews.visibleVerificationActions.filter((item: any) => item.riskLinks.length)
      .map((item: any) => ({
        id: item.id, code: item.code, title: item.title, submittedAt: item.submittedAt,
        riskLinks: readRisks ? item.riskLinks.map((link: any) => ({ risk: { code: link.risk?.code } })) : [],
      }));
    return { riskConfirm, remediate, verify: verifyItems,
      counts: { riskConfirm: riskConfirm.length, remediate: remediate.length, verify: verifyItems.length } };
  }

  async list(user: RequestUser) {
    const { auditorTaskIds, fillWhere, reviewWhere, remediateWhere } = await this.filters(user);
    const [fill, review, remediate, { visibleVerificationActions, riskConfirm }] = await Promise.all([
      QuestionItem.findAll({
        where: fillWhere,
        include: [
          { association: 'task', attributes: ['id', 'name', 'status', ['periodEnd', 'dueDate']] },
          { association: 'evaluationAssets' },
        ],
        order: [['taskId', 'ASC'], ['sequenceNumber', 'ASC']],
      }),
      QuestionItem.findAll({
        where: reviewWhere,
        include: [
          { association: 'task', attributes: ['id', 'name', 'status', ['periodEnd', 'dueDate']] },
          { association: 'evaluationAssets' },
        ],
        order: [['submittedAt', 'ASC']],
      }),
      RemediationAction.findAll({
        where: remediateWhere,
        include: [
          { association: 'riskLinks', include: [{ association: 'risk', attributes: ['id', 'code', 'title', 'taskId'] }] },
          { association: 'findingLinks', include: [{ association: 'finding', attributes: ['id', 'code', 'title', 'taskId'] }] },
        ],
        order: [['dueDate', 'ASC']],
      }),
      this.reviewerQueues(user, auditorTaskIds),
    ]);
    const evaluationItems = [...fill, ...review];
    const evaluationLinks = evaluationItems.flatMap((item: any) => (item.evaluationAssets || []) as EvaluationAsset[]);
    const snapshots = evaluationItems.length ? await AssessmentAsset.findAll({
      where: {
        taskId: { [Op.in]: [...new Set(evaluationItems.map((item) => item.taskId))] },
        assetId: { [Op.in]: [...new Set(evaluationLinks.map((link) => link.assetId))] },
      },
    }) : [];
    const snapshotMap = new Map(snapshots.map((snapshot) => [`${snapshot.taskId}:${snapshot.assetId}`, snapshot]));
    const withSnapshot = (item: QuestionItem) => {
      const rowLinks = ((item as any).evaluationAssets || []) as EvaluationAsset[];
      const itemSnapshots = rowLinks.map((link) => snapshotMap.get(`${item.taskId}:${link.assetId}`)).filter(Boolean) as AssessmentAsset[];
      return {
        ...item.toJSON(),
        assets: itemSnapshots.map((snapshot) => ({ id: snapshot.assetId, code: snapshot.assetCodeSnapshot,
          name: snapshot.assetNameSnapshot, assetType: snapshot.assetTypeSnapshot,
          ownerDepartmentId: snapshot.ownerDepartmentIdSnapshot, ownerDepartmentName: snapshot.ownerDepartmentNameSnapshot })),
        asset: itemSnapshots[0] ? { id: itemSnapshots[0].assetId, code: itemSnapshots[0].assetCodeSnapshot,
          name: itemSnapshots[0].assetNameSnapshot, assetType: itemSnapshots[0].assetTypeSnapshot,
          ownerDepartmentId: itemSnapshots[0].ownerDepartmentIdSnapshot, ownerDepartmentName: itemSnapshots[0].ownerDepartmentNameSnapshot } : null,
      };
    };

    return {
      fill: fill.map(withSnapshot),
      review: review.map(withSnapshot),
      remediate,
      verify: visibleVerificationActions,
      riskConfirm,
      counts: {
        fill: fill.length,
        review: review.length,
        remediate: remediate.length,
        verify: visibleVerificationActions.length,
        riskConfirm: riskConfirm.length,
      },
    };
  }
}

export default new WorkItemService();
