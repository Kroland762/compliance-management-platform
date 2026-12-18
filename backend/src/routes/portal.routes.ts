import { CronExpressionParser } from 'cron-parser';
import { config } from '../config';
import { sql, fail } from '../services/workflow-policy';
import { Router } from 'express';
import { Op } from 'sequelize';
import { authorizeAny, authorize } from '../middlewares/auth';
import { asyncHandler } from '../utils/http';
import { pagination, parsePagination } from '../utils/pagination';
import access from '../services/object-access.service';
import {
  AuditTask,
  Department,
  EvidenceFile,
  EvidenceStatus,
  Finding,
  QuestionItem,
  RemediationAction,
} from '../models';

const router = Router();
router.get(
  '/assessment-plans/preview',
  authorize('assessment_plans', 'read'),
  asyncHandler(async (req, res) => {
    try {
      const cron = CronExpressionParser.parse(String(req.query.expression), { tz: config.businessTimeZone });
      res.json({ success: true, data: { timeZone: config.businessTimeZone, next: cron.next().toISOString() } });
    } catch {
      fail('无效的执行时间规则', 400);
    }
  }),
);
router.get(
  '/tasks/:id/plan-matrix',
  authorize('tasks', 'read'),
  asyncHandler(async (req, res) => {
    const t = await access.taskOrNotFound(req.params.id, req.user!);
    const items = await sql(
      `SELECT q."templateQuestionId" AS "controlPointId",coalesce(a."assetId",q."assetId") AS "assetId",
    q."assignedTo",q."responsibleDepartmentId" FROM #.question_items q
    LEFT JOIN #.evaluation_assets a ON a."questionItemId"=q.id WHERE q."taskId"=$1 ORDER BY q.id,a.id`,
      [t.id],
    );
    res.json({ success: true, data: { items } });
  }),
);
router.get(
  '/evidence',
  authorizeAny(['tasks', 'read'], ['remediation_actions', 'read']),
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const { page, pageSize } = parsePagination(req.query as any);
    const questions = user.permissions.tasks?.includes('read')
      ? await QuestionItem.findAll({
          attributes: ['id', 'taskId'],
          where: await access.evaluationScope(user),
          raw: true,
        })
      : [];
    const actions = user.permissions.remediation_actions?.includes('read')
      ? await RemediationAction.findAll({
          attributes: ['id'],
          where: await access.remediationScope(user),
          raw: true,
        })
      : [];
    const taskIds = new Map(questions.map((q) => [q.id, q.taskId]));
    const { rows, count } = await EvidenceFile.findAndCountAll({
      attributes: [
        'id',
        'questionItemId',
        'remediationActionId',
        'originalFilename',
        'mimeType',
        'fileSize',
        'uploadedAt',
        'version',
      ],
      where: {
        status: EvidenceStatus.ACTIVE,
        deletedAt: null,
        [Op.or]: [
          { questionItemId: { [Op.in]: [...taskIds.keys()] } },
          { remediationActionId: { [Op.in]: actions.map((a) => a.id) } },
        ],
        ...(typeof req.query.keyword === 'string'
          ? { originalFilename: { [Op.iLike]: '%' + req.query.keyword + '%' } }
          : {}),
      },
      order: [
        ['uploadedAt', 'DESC'],
        ['id', 'ASC'],
      ],
      offset: (page - 1) * pageSize,
      limit: pageSize,
    });
    res.json({
      success: true,
      data: {
        items: rows.map((r) => ({ ...r.toJSON(), taskId: taskIds.get(r.questionItemId || '') })),
        pagination: pagination(page, pageSize, count),
      },
    });
  }),
);

router.get(
  '/assessments/summary',
  authorize('tasks', 'read'),
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const projects = await AuditTask.findAll({
      attributes: ['id', 'name', 'status', 'departmentId', 'templateId', 'periodEnd', 'createdAt'],
      where: await access.taskScope(user),
      include: [{ association: 'template', attributes: ['name'] }],
      order: [['createdAt', 'DESC']],
    });
    const taskId = { [Op.in]: projects.map((t) => t.id) };
    const units = user.permissions.evaluations?.includes('read')
      ? await QuestionItem.findAll({
          where: { [Op.and]: [{ taskId }, await access.evaluationScope(user)] },
          attributes: ['taskId', 'workflowStatus', 'complianceStatus', 'controlDomain'],
          raw: true,
        })
      : [];
    const findings = user.permissions.findings?.includes('read')
      ? await Finding.findAll({
          attributes: ['taskId', 'status'],
          where: { [Op.and]: [{ taskId }, await access.findingScope(user)] },
          raw: true,
        })
      : [];
    const names = await Department.findAll({
      where: { id: projects.map((p) => p.departmentId) },
      attributes: ['id', 'name'],
    });
    const departments = Object.fromEntries(names.map((d) => [d.id, d.name]));
    const pending = await sql(
      "SELECT task_id FROM #.approval_requests WHERE state='pending' AND task_id=ANY($1::uuid[])",
      [projects.map((p) => p.id)],
    );
    const approvalIds = new Set(pending.map((r) => r.task_id));
    res.json({
      success: true,
      data: {
        projects: projects.map((p) => ({ ...p.toJSON(), approval: approvalIds.has(p.id) })),
        units,
        findings,
        departments,
      },
    });
  }),
);
export default router;
