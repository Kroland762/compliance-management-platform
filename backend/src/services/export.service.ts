import access from './object-access.service';
import risksService from './risk-domain.service';
import { Actor } from './workflow-policy';
import { addRiskReports } from './risk-reports';
import ExcelJS from 'exceljs';
import { Op } from 'sequelize';
import {
  AuditTask,
  Department,
  EvidenceFile,
  QuestionItem,
  RemediationAction,
  RiskActionLink,
  RiskAffectedAsset,
  RiskRecord,
  RiskSource,
  TenantMember,
} from '../models';
import { decrypt } from '../utils/crypto';

function style(sheet: ExcelJS.Worksheet): void {
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: sheet.getRow(1).getCell(sheet.columnCount).address };
}

class ExportService {
  async exportAuditTask(taskId: string, exportedBy: string): Promise<Buffer> {
    const task = await AuditTask.findByPk(taskId, {
      include: [
        { association: 'creator', attributes: ['username'] },
        { association: 'assignee', attributes: ['username'] },
      ],
    });
    if (!task) throw new Error('任务不存在');
    const items = await QuestionItem.findAll({
      where: { taskId },
      include: [{ association: 'asset', attributes: ['code', 'name'] }],
      order: [['sequenceNumber', 'ASC'], ['assetId', 'ASC']],
    });
    const workbook = new ExcelJS.Workbook();
    workbook.creator = exportedBy;
    workbook.created = new Date();
    const sheet = workbook.addWorksheet('评估单元');
    sheet.columns = [
      { header: '评估名称', key: 'task', width: 24 },
      { header: '控制项编号', key: 'seq', width: 14 },
      { header: '控制域', key: 'domain', width: 20 },
      { header: '控制项', key: 'point', width: 42 },
      { header: '资产编码', key: 'assetCode', width: 20 },
      { header: '资产名称', key: 'assetName', width: 24 },
      { header: '现状说明', key: 'answer', width: 42 },
      { header: '符合性', key: 'compliance', width: 18 },
      { header: '流程状态', key: 'workflow', width: 18 },
      { header: '自审', key: 'selfReview', width: 10 },
    ];
    for (const item of items) {
      const value: any = item.toJSON();
      sheet.addRow({
        task: task.name || task.assessmentTarget,
        seq: item.sequenceNumber,
        domain: item.controlDomain,
        point: item.controlPoint,
        assetCode: value.asset?.code,
        assetName: value.asset?.name,
        answer: item.currentStatusDescription ? decrypt(item.currentStatusDescription) : '',
        compliance: item.complianceStatus,
        workflow: item.workflowStatus,
        selfReview: item.reviewedBy && item.reviewedBy === item.assignedTo ? '是' : '否',
      });
    }
    style(sheet);
    const metadata = workbook.addWorksheet('导出信息');
    metadata.addRows([
      ['评估名称', task.name || task.assessmentTarget],
      ['导出时间', new Date().toISOString()],
      ['导出人', exportedBy],
    ]);
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  async exportRisks(
    filters: Record<string, unknown>,
    user: Actor,
    metadata: { tenantName: string; exportedBy: string },
  ): Promise<Buffer> {
    const management = filters.report === 'management';
    const where = await risksService.listWhere(management ? { metric: 'active' } : filters, user);
    where[Op.and].push(await access.riskScope(user, 'export'));
    const risks = await RiskRecord.findAll({ where, order: [['identifiedAt', 'DESC'], ['id', 'ASC']] });
    const codes = new Map(risks.map(risk => [risk.id, risk.code]));
    const can = (key: keyof Actor["permissions"]) => user.permissions[key]?.includes('read');
    const riskIds = risks.map((risk) => risk.id);
    const taskIds = [...new Set(risks.map((risk) => risk.taskId).filter(Boolean))] as string[];
    const tasks = can("tasks") && taskIds.length
      ? await AuditTask.findAll({
        where: { [Op.and]: [await access.taskScope(user), { id: taskIds }] },
        include: [{ association: 'template', attributes: ['name'] }],
      })
      : [];
    const riskFilter = { riskId: { [Op.in]: riskIds } };
    const sources = can('evaluations') ? await RiskSource.findAll({
      where: riskFilter,
      include: [{ association: 'controlEvaluation', required: true, where: await access.evaluationScope(user) }],
    }) : [];
    const impacts = can('assets') ? await RiskAffectedAsset.findAll({
      where: riskFilter,
      include: [{ association: 'asset', required: true, where: await access.assetScope(user) }],
    }) : [];
    const related = can('remediation_actions') ? await RiskActionLink.findAll({ where: riskFilter }) : [];
    const actions = can('remediation_actions') ? await RemediationAction.findAll({
      where: { [Op.and]: [await access.remediationScope(user), management ? {} : { id: related.map(link => link.actionId) }] },
      order: [['dueDate', 'ASC'], ['id', 'ASC']],
    }) : [];
    const actionIds = actions.map(action => action.id);
    const actionById = new Map(actions.map((action) => [action.id, action]));
    const links = related.filter(link => actionById.has(link.actionId));
    const [departments, members] = await Promise.all([
      Department.findAll({ where: { id: { [Op.in]: [...new Set([...risks, ...actions].map(item => item.ownerDepartmentId))] } } }),
      TenantMember.findAll({ where: { userId: { [Op.in]: [...new Set(risks.flatMap(risk => [risk.ownerUserId, risk.reviewerUserId, risk.createdBy, risk.acceptedBy]).concat(actions.map(a => a.ownerUserId)).filter(Boolean))] as string[] } } }),
    ]);
    const departmentNames = new Map(departments.map((item) => [item.id, item.name]));
    const memberNames = new Map(members.map((item) => [item.userId, item.displayName]));
    const taskNames = new Map(tasks.map((item) => [item.id, item.name || item.assessmentTarget]));
    const evidence = await EvidenceFile.findAll({
      where: {
        status: 'active',
        scanStatus: "clean",
        [Op.or]: [
          { questionItemId: { [Op.in]: (sources as RiskSource[]).map((source) => source.controlEvaluationId) } },
          { remediationActionId: { [Op.in]: actionIds } },
        ],
      },
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = metadata.exportedBy;
    workbook.created = new Date();
    await addRiskReports(workbook, user, risks, actions, taskNames, memberNames, management);
    const metadataSheet = workbook.addWorksheet('报告信息');
    metadataSheet.addRows([
      ['租户', metadata.tenantName],
      ['导出时间', new Date().toISOString()],
      ['导出人', metadata.exportedBy],
      ['风险数量', risks.length],
      ['涉及标准', [...new Set(tasks.map((task: any) => task.template?.name).filter(Boolean))].join('、') || '—'],
      ['评估周期', tasks.map((task) =>
        `${task.name || task.assessmentTarget}: ${task.periodStart || '—'} 至 ${task.periodEnd || '—'}`).join('\n') || '—'],
      ['包含单人自审', (links as RiskActionLink[]).some((link) => link.selfReview) ? '是' : '否'],
    ]);
    metadataSheet.getColumn(1).width = 20;
    metadataSheet.getColumn(2).width = 80;
    const riskSheet = workbook.addWorksheet('风险');
    riskSheet.columns = [
      { header: '风险编号', key: 'code', width: 22 },
      { header: '标题', key: 'title', width: 30 },
      { header: '描述', key: 'description', width: 42 },
      { header: '创建方式', key: 'creationMode', width: 18 },
      { header: '发现来源', key: 'discoverySource', width: 22 },
      { header: '来源说明', key: 'discoverySourceDetail', width: 42 },
      { header: '来源引用', key: 'sourceReference', width: 34 },
      { header: '关联项目', key: 'task', width: 28 },
      { header: '等级', key: 'riskLevel', width: 12 },
      { header: '处置策略', key: 'strategy', width: 16 },
      { header: '状态', key: 'status', width: 22 },
      { header: '责任部门', key: 'department', width: 38 },
      { header: '负责人', key: 'owner', width: 38 },
      { header: '审核人', key: 'reviewer', width: 24 },
      { header: '期限', key: 'dueDate', width: 16 },
      { header: '确认时间', key: 'confirmedAt', width: 24 },
      { header: '关闭时间', key: 'closedAt', width: 24 },
    ];
    risks.forEach((risk) => riskSheet.addRow({
      code: risk.code,
      title: risk.title,
      description: risk.description,
      creationMode: risk.creationMode,
      discoverySource: risk.discoverySource,
      discoverySourceDetail: risk.discoverySourceDetail,
      sourceReference: risk.sourceReference,
      task: risk.taskId ? taskNames.get(risk.taskId) : '',
      riskLevel: risk.riskLevel,
      strategy: risk.treatmentStrategy,
      status: risk.status,
      department: departmentNames.get(risk.ownerDepartmentId) || '',
      owner: memberNames.get(risk.ownerUserId) || '',
      reviewer: risk.reviewerUserId ? memberNames.get(risk.reviewerUserId) || '' : '',
      dueDate: risk.dueDate,
      confirmedAt: risk.confirmedAt,
      closedAt: risk.closedAt,
    }));

    const sourceSheet = workbook.addWorksheet('来源');
    sourceSheet.columns = [
      { header: '风险编号', key: 'riskCode', width: 22 },
      { header: '来源类型', key: 'sourceType', width: 22 },
      { header: '来源说明', key: 'sourceDetail', width: 42 },
      { header: '来源引用', key: 'sourceReference', width: 34 },
      { header: '评估单元ID', key: 'evaluationId', width: 38 },
      { header: '控制项编号', key: 'sequenceNumber', width: 16 },
      { header: '控制项', key: 'controlPoint', width: 42 },
      { header: '关系类型', key: 'relationType', width: 16 },
      { header: '说明', key: 'rationale', width: 34 },
    ];
    (sources as any[]).forEach((source) => sourceSheet.addRow({
      riskCode: codes.get(source.riskId),
      sourceType: 'compliance_assessment',
      evaluationId: source.controlEvaluationId,
      sequenceNumber: source.controlEvaluation?.sequenceNumber,
      controlPoint: source.controlEvaluation?.controlPoint,
      relationType: source.relationType,
      rationale: source.rationale,
    }));
    risks.filter((risk) => risk.taskId === null).forEach((risk) => sourceSheet.addRow({
      riskCode: risk.code,
      sourceType: risk.discoverySource,
      sourceDetail: risk.discoverySourceDetail,
      sourceReference: risk.sourceReference,
      rationale: risk.discoverySourceDetail,
    }));

    const assetSheet = workbook.addWorksheet('受影响资产');
    assetSheet.columns = [
      { header: '风险编号', key: 'riskCode', width: 22 },
      { header: '资产编码', key: 'assetCode', width: 20 },
      { header: '资产名称', key: 'assetName', width: 26 },
      { header: '影响等级', key: 'impactLevel', width: 16 },
      { header: '影响说明', key: 'description', width: 42 },
    ];
    (impacts as any[]).forEach((impact) => assetSheet.addRow({
      riskCode: codes.get(impact.riskId),
      assetCode: impact.asset?.code,
      assetName: impact.asset?.name,
      impactLevel: impact.impactLevel,
      description: impact.impactDescription,
    }));

    const actionSheet = workbook.addWorksheet('整改行动');
    actionSheet.columns = [
      { header: '行动编号', key: 'code', width: 22 },
      { header: '标题', key: 'title', width: 30 },
      { header: '描述', key: 'description', width: 42 },
      { header: '负责人', key: 'owner', width: 38 },
      { header: '责任部门', key: 'department', width: 38 },
      { header: '期限', key: 'dueDate', width: 16 },
      { header: '状态', key: 'status', width: 22 },
    ];
    actions.forEach((action) => actionSheet.addRow({
      code: action.code,
      title: action.title,
      description: action.description,
      owner: memberNames.get(action.ownerUserId) || action.ownerUserId,
      department: departmentNames.get(action.ownerDepartmentId) || action.ownerDepartmentId,
      dueDate: action.dueDate,
      status: action.status,
    }));

    const verificationSheet = workbook.addWorksheet('逐风险复核');
    verificationSheet.columns = [
      { header: '风险编号', key: 'riskCode', width: 22 },
      { header: '行动编号', key: 'actionCode', width: 22 },
      { header: '是否必要', key: 'required', width: 12 },
      { header: '复核结论', key: 'status', width: 18 },
      { header: '复核意见', key: 'comment', width: 42 },
      { header: '自审', key: 'selfReview', width: 10 },
      { header: '复核时间', key: 'verifiedAt', width: 24 },
    ];
    (links as RiskActionLink[]).forEach((link) => verificationSheet.addRow({
      riskCode: codes.get(link.riskId),
      actionCode: actionById.get(link.actionId)?.code,
      required: link.isRequired ? '是' : '否',
      status: link.verificationStatus,
      comment: link.reviewComment,
      selfReview: link.selfReview ? '是' : '否',
      verifiedAt: link.verifiedAt,
    }));

    const evidenceSheet = workbook.addWorksheet('证据索引');
    evidenceSheet.columns = [
      { header: '证据ID', key: 'id', width: 38 },
      { header: '父对象类型', key: 'parentType', width: 18 },
      { header: '父对象ID', key: 'parentId', width: 38 },
      { header: '原始文件名', key: 'filename', width: 36 },
      { header: 'MIME', key: 'mime', width: 24 },
      { header: 'SHA-256', key: 'sha', width: 66 },
      { header: '用途', key: 'purpose', width: 18 },
      { header: '上传时间', key: 'uploadedAt', width: 24 },
    ];
    evidence.forEach((file) => evidenceSheet.addRow({
      id: file.id,
      parentType: file.questionItemId ? '评估单元' : '整改行动',
      parentId: file.questionItemId || file.remediationActionId,
      filename: file.originalFilename,
      mime: file.mimeType,
      sha: file.sha256,
      purpose: file.evidencePurpose || file.evidenceType,
      uploadedAt: file.uploadedAt,
    }));
    [riskSheet, sourceSheet, assetSheet, actionSheet, verificationSheet, evidenceSheet].forEach(style);
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}

export default new ExportService();
