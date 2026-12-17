import { Router } from 'express';
import { randomUUID } from 'crypto';
import { Op } from 'sequelize';
import { authorize } from '../middlewares/auth';
import { asyncHandler } from '../utils/http';
import { Actor, fail, record, sql } from '../services/workflow-policy';
import access from '../services/object-access.service';
import { mutation } from '../utils/workflow-mutation';
import {
  AuditTask,
  RiskRecord,
  ProductComplianceDossier,
  RemediationAction,
  AssessmentAsset,
  Asset,
  Finding,
  Department,
  Notification,
} from '../models';
import Problem from '../models/account/ProblemAccount';

const router = Router();
async function graph(u: Actor) {
  const p = u.permissions;
  const tasks = p.tasks?.includes('read')
    ? await AuditTask.findAll({ attributes: ['id', 'name'], where: await access.taskScope(u) })
    : [];
  const risks = p.risks?.includes('read')
    ? await RiskRecord.findAll({
        attributes: ['id', 'code', 'title', 'ownerDepartmentId', 'discoverySource', 'status'],
        where: await access.riskScope(u),
      })
    : [];
  const problems = p.problems?.includes('read')
    ? await Problem.findAll({ attributes: ['id', 'accountId'], where: await access.accountProblemScope(u) })
    : [];
  const dossiers = p.product_dossiers?.includes('read')
    ? await ProductComplianceDossier.findAll({
        attributes: ['id', 'revisionNumber', 'productVersionId'],
        where: await access.dossierScope(u),
      })
    : [];
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  const links = await sql(
    `SELECT * FROM #.business_links WHERE (problem_id=ANY($1::uuid[]) OR dossier_id=ANY($2::uuid[]))
    AND (task_id=ANY($3::uuid[]) OR risk_id=ANY($4::uuid[])) ORDER BY created DESC`,
    [ids(problems), ids(dossiers), ids(tasks), ids(risks)]
  );
  return { tasks, risks, problems, dossiers, links };
}
router.get(
  '/business-links',
  asyncHandler(async (req, res) => {
    const { tasks, risks, problems, dossiers, links } = await graph(req.user!);
    const { type, id } = req.query;
    const names = new Map([
      ...tasks.map((t) => [t.id, t.name] as const),
      ...risks.map((r) => [r.id, r.code + ' ' + r.title] as const),
      ...problems.map((p) => [p.id, '账户问题 ' + p.accountId] as const),
      ...dossiers.map((d) => [d.id, '产品档案 R' + d.revisionNumber + ' · ' + d.id.slice(0, 8)] as const),
    ]);
    const related = links
      .filter((l) => l[String(type) + '_id'] === id)
      .map((l) => {
        const target =
          type === 'task' || type === 'risk'
            ? l.problem_id
              ? 'problem'
              : 'dossier'
            : l.task_id
            ? 'task'
            : 'risk';
        const key = l[target + '_id'];
        return { type: target, id: key, label: names.get(key) };
      });
    const options =
      type === 'problem' || type === 'dossier'
        ? [...tasks, ...risks].map((t) => ({
            id: t.id,
            label: names.get(t.id),
            type: 'code' in t ? 'risk' : 'task',
          }))
        : [];
    res.json({ success: true, data: { related, options } });
  })
);
router.post(
  '/business-links',
  mutation('source.link', async (req, tx) => {
    const { source, target, sourceId, targetId } = req.body;
    const u = req.user!;
    if (!['dossier', 'problem'].includes(source) || !['task', 'risk'].includes(target)) fail('无效关联', 400);
    const a = source === 'dossier' ? 'product_dossiers' : 'problems';
    const b = target === 'task' ? 'tasks' : 'risks';
    if (!u.permissions[a]?.includes('read') || !u.permissions[b]?.includes('read')) fail('无权关联', 403);
    const left =
      source === 'dossier'
        ? access.dossierOrNotFound.bind(access)
        : access.accountProblemOrNotFound.bind(access);
    const right = target === 'task' ? access.taskOrNotFound.bind(access) : access.riskOrNotFound.bind(access);
    await left(sourceId, u);
    await right(targetId, u);
    const dest = await right(targetId, u);
    if (u.permissions[a]?.includes('update')) await left(sourceId, u, 'update');
    else if (!u.permissions[b]?.includes('create') || dest.createdBy !== u.userId) fail('无权关联', 403);
    const [row] = await sql(
      `INSERT INTO #.business_links(id,dossier_id,problem_id,task_id,risk_id,actor)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [
        randomUUID(),
        source === 'dossier' ? sourceId : null,
        source === 'problem' ? sourceId : null,
        target === 'task' ? targetId : null,
        target === 'risk' ? targetId : null,
        u.userId,
      ],
      tx
    );
    if (!row) fail('记录已关联');
    await record(u, targetId, '关联来源 ' + source + ' ' + sourceId, tx);
    return row;
  })
);
router.get(
  '/analytics/cross-module',
  authorize('dashboard', 'read'),
  asyncHandler(async (req, res) => {
    const u = req.user!,
      p = u.permissions;
    const { tasks, risks, problems, dossiers, links } = await graph(u);
    const distinct = (key: string, other: string) =>
      new Set(links.filter((l) => l[key] && l[other]).map((l) => l[key])).size;
    const assets = p.assets?.includes('read')
      ? await Asset.findAll({ attributes: ['id', 'name'], where: await access.assetScope(u) })
      : [];
    const coverage = await AssessmentAsset.findAll({
      attributes: ['assetId', 'taskId'],
      where: { assetId: assets.map((a) => a.id), taskId: tasks.map((t) => t.id), scopeStatus: 'included' },
    });
    const actions = p.remediation_actions?.includes('read')
      ? await RemediationAction.findAll({
          attributes: ['id', 'title', 'status', 'dueDate', 'completedAt'],
          where: await access.remediationScope(u),
        })
      : [];
    const findings = p.findings?.includes('read')
      ? await Finding.count({ where: await access.findingScope(u) })
      : null;
    const departments = await Department.findAll({
      attributes: ['id', 'name'],
      where: { id: { [Op.in]: risks.map((r) => r.ownerDepartmentId) } },
    });
    const recent = p.notifications?.includes('read')
      ? await Notification.findAll({
          attributes: ['id', 'title', 'createdAt'],
          where: { userId: u.userId },
          order: [['createdAt', 'DESC']],
          limit: 5,
        })
      : [];
    const assetNames = new Map(assets.map((a) => [a.id, a.name]));
    const taskNames = new Map(tasks.map((t) => [t.id, t.name]));
    const riskNames = new Map(risks.map((r) => [r.id, r.title]));
    const months = Array.from({ length: 6 }, (_, i) => {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth() + i - 5, 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      const due = actions.filter((a) => new Date(a.dueDate) >= start && new Date(a.dueDate) < end);
      return {
        month: start.getFullYear() + '-' + String(start.getMonth() + 1).padStart(2, '0'),
        total: due.length,
        rows: due.map((a) => ({
          id: a.id,
          title: a.title,
          source: a.dueDate,
          completed: a.status === 'completed',
          overdue: !['completed', 'cancelled'].includes(a.status) && new Date(a.dueDate) < now,
        })),
        completed: due.filter((a) => a.status === 'completed').length,
        overdue: due.filter(
          (a) => !['completed', 'cancelled'].includes(a.status) && new Date(a.dueDate) < now
        ).length,
      };
    });
    res.json({
      success: true,
      data: {
        recent,
        months,
        findings,
        covered: new Set(coverage.map((c) => c.assetId)).size,
        details: {
          coverage: coverage.map((c) => ({
            source: assetNames.get(c.assetId),
            id: c.taskId,
            title: taskNames.get(c.taskId),
          })),
          assessed: links
            .filter((l) => l.dossier_id && l.task_id)
            .map((l) => ({ source: l.dossier_id, id: l.task_id, title: taskNames.get(l.task_id) })),
          linked: links
            .filter((l) => l.problem_id && l.risk_id)
            .map((l) => ({ source: l.problem_id, id: l.risk_id, title: riskNames.get(l.risk_id) })),
        },
        assets: assets.length,
        dossiers: dossiers.length,
        problems: problems.length,
        assessed: distinct('dossier_id', 'task_id'),
        linked: distinct('problem_id', 'risk_id'),
        sources: [...new Set(risks.map((r) => r.discoverySource))].map((key) => ({
          key,
          count: risks.filter((r) => r.discoverySource === key).length,
        })),
        departments: departments.map((d) => ({
          id: d.id,
          name: d.name,
          count: risks.filter((r) => r.ownerDepartmentId === d.id).length,
        })),
      },
    });
  })
);
export default router;
