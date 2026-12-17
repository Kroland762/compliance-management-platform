import { randomUUID } from 'crypto';
import { Op, Transaction } from 'sequelize';
import db from '../config/database';
import { reviewDay as today } from './risk-dashboard.service';
import {
  RiskRecord,
  RiskLifecycleStatus,
  TreatmentStrategy,
  NotificationType,
  OperationType,
  User,
  RoleTemplate,
} from '../models';
import access from './object-access.service';
import members from './member-context.service';
import audit from './audit-log.service';
import notifications from './notification.service';
import { Actor, sql, fail } from './workflow-policy';
import { assertLockVersion } from '../utils/optimistic-lock';
import { parsePagination, pagination } from '../utils/pagination';

export function validDue(value: unknown, now = today()) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    value <= now ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    fail('请选择有效的未来复查日期', 400);
  return value;
}
async function eligible(id: string, userId: string) {
  try {
    const account = await User.findByPk(userId);
    if (!account?.isActive) return false;
    if (account.globalRoleTemplateId) {
      const role = await RoleTemplate.findByPk(account.globalRoleTemplateId);
      return !!role?.permissions.risks?.includes('accept') && role.permissions.risks.includes('read');
    }
    const ctx = await members.resolve(userId, false);
    if (!ctx?.permissions.risks?.includes('accept') || !ctx.permissions.risks.includes('read')) return false;
    const actor: Actor = {
      ...ctx,
      userId,
      memberId: ctx.member.id,
      isGlobalAdmin: false,
      username: '',
      role: '',
      mustChangePassword: false,
      tokenKind: 'tenant',
      sessionId: '',
    };
    await access.riskOrNotFound(id, actor);
    await access.riskOrNotFound(id, actor, 'accept');
    return true;
  } catch (e: any) {
    if ([403, 404].includes(e.statusCode)) return false;
    throw e;
  }
}
async function candidates(risk: RiskRecord, user: Actor) {
  const list = await sql(
    `SELECT DISTINCT m."userId" id,m."displayName" name FROM #.tenant_members m
 JOIN #.member_roles mr ON m.id=mr."memberId" JOIN #.roles r ON r.id=mr."roleId"
 WHERE m.status='active' AND jsonb_exists(r.permissions->'risks','accept') AND m."userId" NOT IN ($1,$2)`,
    [user.userId, risk.ownerUserId]
  );
  const result = [];
  for (const row of list) if (await eligible(risk.id, row.id)) result.push(row);
  return result;
}
const current = (r: any, risk: RiskRecord) =>
  r.state === 'pending' && (r.version !== risk.lockVersion || r.due <= today()) ? 'expired' : r.state;
export async function history(id: string, user: Actor) {
  const risk = await access.riskOrNotFound(id, user);
  await access.riskOrNotFound(id, user, 'accept');
  const rows = await sql(
    `SELECT r.*,r.due::text AS due,coalesce(a."displayName",'平台管理员') applicant_name,b."displayName" reviewer_name
 FROM #.risk_reviews r LEFT JOIN #.tenant_members a ON a."userId"=r.applicant LEFT JOIN #.tenant_members b ON b."userId"=r.reviewer WHERE risk_id=$1 ORDER BY created DESC`,
    [id]
  );
  const items = rows.map((r) => ({
    ...r,
    state: current(r, risk),
    mine: r.applicant === user.userId,
    assigned: r.reviewer === user.userId,
  }));
  return {
    items,
    today: today(),
    candidates: items.some((r) => r.state === 'pending') ? [] : await candidates(risk, user),
  };
}
export async function queue(user: Actor, query: any) {
  const { page, pageSize } = parsePagination(query);
  const day = today();
  const ids = await sql(
    `SELECT r.risk_id FROM #.risk_reviews r JOIN #.risk_records k ON k.id=r.risk_id
 WHERE r.state='pending' AND (r.applicant=$1 OR r.reviewer=$1) AND r.due>$2 AND r.version=k."lockVersion"`,
    [user.userId, day]
  );
  const { rows, count } = await RiskRecord.findAndCountAll({
    where: {
      [Op.and]: [
        await access.riskScope(user),
        await access.riskScope(user, 'accept'),
        {
          [Op.or]: [
            { id: { [Op.in]: ids.map((r) => r.risk_id) } },
            {
              status: RiskLifecycleStatus.ACCEPTED,
              [Op.or]: [
                { ownerUserId: user.userId },
                { acceptedBy: user.userId },
                { reviewerUserId: user.userId },
              ],
            },
          ],
        },
        ...(query.keyword
          ? [{ [Op.or]: ['code', 'title'].map((k) => ({ [k]: { [Op.iLike]: '%' + query.keyword + '%' } })) }]
          : []),
      ],
    },
    attributes: ['id', 'code', 'title', 'reviewDueDate', 'lockVersion', 'status'],
    limit: pageSize,
    offset: (page - 1) * pageSize,
    order: [
      ['reviewDueDate', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const pending = await sql(
    "SELECT risk_id,reviewer,due::text,version,state FROM #.risk_reviews WHERE state='pending' AND risk_id=ANY($1::uuid[])",
    [rows.map((r) => r.id)]
  );
  return {
    items: rows.map((r) => {
      const p = pending.find((a) => a.risk_id === r.id);
      return {
        id: r.id,
        code: r.code,
        title: r.title,
        due: p?.due || r.reviewDueDate,
        stage:
          p && current(p, r) === 'pending'
            ? p.reviewer === user.userId
              ? '待我审批'
              : '等待审批'
            : r.status !== 'accepted'
            ? '申请已失效'
            : String(r.reviewDueDate) < day
            ? '复评逾期'
            : String(r.reviewDueDate) === day
            ? '今日复评'
            : '计划复评',
      };
    }),
    pagination: pagination(page, pageSize, count),
  };
}
const notify = (risk: RiskRecord, userId: string, title: string, tx: Transaction) =>
  notifications.create(
    {
      userId,
      title,
      taskId: risk.taskId,
      type: NotificationType.RISK_REVIEW_DUE,
      content: risk.code + ' ' + risk.title + ' · ' + title,
    },
    tx
  );
const log = (risk: RiskRecord, userId: string, operationDetails: string, tx: Transaction) =>
  audit.log(
    {
      userId,
      operationType: OperationType.UPDATE,
      resourceType: 'risk',
      resourceId: risk.id,
      operationDetails,
      success: true,
      departmentId: risk.ownerDepartmentId,
    },
    tx
  );
export async function change(id: string, user: Actor, expected: number, body: any, tx: Transaction) {
  await access.riskOrNotFound(id, user);
  await access.riskOrNotFound(id, user, 'accept');
  const risk = await RiskRecord.findByPk(id, { transaction: tx, lock: tx.LOCK.UPDATE });
  if (!risk) fail('风险不存在', 404);
  assertLockVersion(risk.lockVersion, expected);
  const [p] = await sql(
    "SELECT *,due::text AS due FROM #.risk_reviews WHERE risk_id=$1 AND state='pending' FOR UPDATE",
    [id],
    tx
  );
  const active = p && current(p, risk) === 'pending';
  if (!body || typeof body !== 'object') fail('缺少申请内容', 400);
  const { action, reviewer } = body;
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length > 2000) fail('说明不能超过2000字', 400);
  const version = expected + 1;
  if (p && !active)
    await sql("UPDATE #.risk_reviews SET state='expired',decided=now() WHERE id=$1 RETURNING id", [p.id], tx);
  if (action === 'apply' || action === 'reopened') {
    if (active || !['open', 'remediating', 'accepted'].includes(risk.status)) fail('当前状态不能提交');
    if (!reason) fail('请填写依据', 400);
    const reopen = action === 'reopened';
    if (reopen && risk.status !== 'accepted') fail('仅可重新处置已接受风险');
    const due = reopen ? null : validDue(body.reviewDueDate);
    if (due && risk.status === 'accepted' && risk.reviewDueDate && due <= String(risk.reviewDueDate))
      fail('续期日期须晚于原复查日期', 400);
    if (
      !reopen &&
      (typeof reviewer !== 'string' ||
        reviewer === user.userId ||
        reviewer === risk.ownerUserId ||
        !(await candidates(risk, user)).some((r) => r.id === reviewer))
    )
      fail('请选择独立审批人', 403);
    const request = randomUUID();
    await sql(
      `INSERT INTO #.risk_reviews(id,risk_id,applicant,reviewer,reason,due,version,state,decided)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [
        request,
        id,
        user.userId,
        reopen ? null : reviewer,
        reason,
        due,
        version,
        reopen ? 'reopened' : 'pending',
        reopen ? new Date() : null,
      ],
      tx
    );
    if (reopen) {
      await risk.update(
        {
          status: RiskLifecycleStatus.OPEN,
          treatmentStrategy: TreatmentStrategy.MITIGATE,
          reviewDueDate: null,
          lockVersion: version,
        },
        { transaction: tx }
      );
      await notify(risk, risk.ownerUserId, '复评转回风险处置', tx);
    } else {
      await risk.update({ lockVersion: version }, { transaction: tx });
      await notify(risk, reviewer, '风险接受待审批', tx);
    }
    await log(risk, user.userId, (reopen ? '复评转回处置 ' : '提交风险接受审批 ') + request, tx);
    return { id: request };
  }
  if (!active || p.id !== body.requestId) fail('申请已失效，请刷新');
  if (action === 'withdrawn') {
    if (p.applicant !== user.userId) fail('仅申请人可撤回', 403);
  } else {
    if (!['approved', 'rejected'].includes(action)) fail('未知操作', 400);
    if (p.reviewer !== user.userId || p.applicant === user.userId || risk.ownerUserId === user.userId)
      fail('仅独立审批人可决定', 403);
    if (action === 'rejected' && !reason) fail('请填写退回原因', 400);
  }
  if (action === 'approved') {
    if (!(await eligible(id, user.userId))) fail('审批权限已变更', 403);
    if (!(await eligible(id, p.applicant))) fail('申请人权限已变更');
    await (await import('./risk-domain.service')).default.accept(id, p.reason, p.due, user, expected, tx);
  } else await risk.update({ lockVersion: version }, { transaction: tx });
  await sql(
    'UPDATE #.risk_reviews SET state=$1,comment=$2,decided=now() WHERE id=$3 RETURNING id',
    [action, reason, p.id],
    tx
  );
  await notify(
    risk,
    action === 'withdrawn' ? p.reviewer : p.applicant,
    action === 'approved' ? '风险接受已批准' : action === 'withdrawn' ? '风险接受已撤回' : '风险接受已退回',
    tx
  );
  await log(risk, user.userId, '风险接受 ' + action + ' ' + p.id, tx);
  return { id: p.id, state: action };
}
export async function remind(id: string, day = today()) {
  return db.transaction(async (tx) => {
    const risk = await RiskRecord.findByPk(id, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!risk || risk.status !== 'accepted' || !risk.reviewDueDate) return { disableSchedule: true };
    const days = (Date.parse(String(risk.reviewDueDate)) - Date.parse(day)) / 86400000;
    if (days <= 7) {
      const stage = days > 0 ? '风险复评即将到期' : days === 0 ? '风险今日复评' : '风险复评逾期，请及时处置';
      const recipients = new Set([risk.ownerUserId]);
      if (days < 0)
        for (const uid of [risk.acceptedBy, risk.reviewerUserId])
          if (uid && (await eligible(id, uid))) recipients.add(uid);
      for (const uid of recipients) {
        const rows = await sql(
          'INSERT INTO #.risk_review_notices VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING stage',
          [
            id,
            risk.acceptedAt || risk.createdAt,
            days < 0 ? stage + '-' + Math.floor((-days - 1) / 7) : stage,
            uid,
          ],
          tx
        );
        if (rows.length) {
          await notify(risk, uid, stage, tx);
          await log(risk, risk.ownerUserId, stage + ' ' + uid, tx);
        }
      }
    }
    return { disableSchedule: false };
  });
}
