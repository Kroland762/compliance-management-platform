import { col, fn, Op, where, type WhereOptions } from 'sequelize';
import { config } from '../config';
import { Department, RemediationAction, RemediationActionStatus, RiskLifecycleStatus, RiskRecord } from '../models';
import { AppError } from '../utils/http';
import access from './object-access.service';

type User = NonNullable<Express.Request['user']>;
const active = { status: { [Op.ne]: RiskLifecycleStatus.CANCELLED } };
const openStatuses = [RiskLifecycleStatus.OPEN, RiskLifecycleStatus.REMEDIATING, RiskLifecycleStatus.PENDING_VERIFICATION];
export const reviewDay = () => new Intl.DateTimeFormat('sv-SE',{timeZone:config.businessTimeZone}).format(new Date());
const expired = () => ({status:RiskLifecycleStatus.ACCEPTED,reviewDueDate:{[Op.lt]:reviewDay()}});
const monthKey = (field: string) => fn('to_char', fn('timezone', config.businessTimeZone, col(field)), 'YYYY-MM');

export function dashboardFilters(query: Record<string, unknown>): WhereOptions[] {
  const clauses: WhereOptions[] = [];
  if (query.metric) {
    if (query.metric === 'active') clauses.push(active);
    else if (query.metric === 'severe') clauses.push(active, { riskLevel: { [Op.in]: ['high', 'critical'] } });
    else if (query.metric === 'unresolved') clauses.push({[Op.or]:[{status:{[Op.in]:openStatuses}},expired()]});
    else throw new AppError(400, 'VALIDATION_ERROR', '无效的风险指标');
  }
  if (query.month || query.event) {
    if (typeof query.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(query.month)
      || (query.event !== 'created' && query.event !== 'closed')) {
      throw new AppError(400, 'VALIDATION_ERROR', '无效的风险趋势筛选');
    }
    clauses.push(active, where(monthKey(query.event === 'closed' ? 'closedAt' : 'identifiedAt'), query.month));
  }
  return clauses;
}

export const overdueAction = () => ({
  dueDate: { [Op.lt]: new Date() },
  status: { [Op.notIn]: [RemediationActionStatus.COMPLETED, RemediationActionStatus.CANCELLED] },
});

export async function riskSummary(user: User, forExport = false) {
  const read = await access.riskScope(user);
  const scope = forExport ? { [Op.and]: [read, await access.riskScope(user, 'export')] } : read;
  const visible = { [Op.and]: [scope, active] };
  const now = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: config.businessTimeZone })
    .formatToParts(new Date());
  const year = Number(now.find(p => p.type === 'year')!.value);
  const month = Number(now.find(p => p.type === 'month')!.value);
  const months = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(year, month - 6 + i, 1)).toISOString().slice(0, 7));

  async function grouped(field: string, monthly = false) {
    const expression = monthly ? monthKey(field) : col(field);
    const rows = await RiskRecord.findAll({
      attributes: [[expression, 'key'], [fn('count', col('id')), 'count']],
      where: monthly ? { [Op.and]: [visible, where(expression, { [Op.in]: months })] } : visible,
      group: [expression], raw: true,
    }) as unknown as Array<{ key: string; count: string }>;
    return rows.map(row => ({ key: row.key, count: Number(row.count) }))
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  }
  const actionScope = user.permissions.remediation_actions?.includes('read') ? await access.remediationScope(user) : null;
  const [levels, sources, departments, statuses, created, closed, overdue, verification, expiredCount] = await Promise.all([
    grouped('riskLevel'), grouped('discoverySource'), grouped('ownerDepartmentId'), grouped('status'),
    grouped('identifiedAt', true), grouped('closedAt', true),
    actionScope ? RemediationAction.count({ where: { [Op.and]: [actionScope, overdueAction()] } }) : null,
    actionScope ? RemediationAction.count({ where: { [Op.and]: [actionScope, { status: RemediationActionStatus.PENDING_VERIFICATION }] } }) : null,
    RiskRecord.count({where:{[Op.and]:[scope,expired()]}}),
  ]);
  const names = new Map((departments.length ? await Department.findAll({
    where: { id: { [Op.in]: departments.map(d => d.key) } }, attributes: ['id', 'name'],
  }) : []).map(d => [d.id, d.name]));
  return {
    counts: {
      total: levels.reduce((n, row) => n + row.count, 0),
      severe: levels.filter(r => ['critical', 'high'].includes(r.key)).reduce((n, row) => n + row.count, 0),
      unresolved: expiredCount + statuses.filter(r => openStatuses.some(s => s === r.key)).reduce((n, row) => n + row.count, 0),
      confirmation: statuses.find(r => r.key === RiskLifecycleStatus.PENDING_CONFIRMATION)?.count ?? 0,
      overdue, verification,
    },
    levels, sources, departments: departments.map(d => ({ ...d, label: names.get(d.key) ?? '未命名部门' })),
    trend: months.map(key => ({ month: key, created: created.find(r => r.key === key)?.count ?? 0,
      closed: closed.find(r => r.key === key)?.count ?? 0 })),
  };
}
