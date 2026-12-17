import { createHash, randomUUID } from 'crypto';
import { Op, Transaction } from 'sequelize';
import { Finding, ProductComplianceDossier as Dossier, RiskRecord, RiskFindingLink } from '../models';
import Problem from '../models/account/ProblemAccount';
import access from './object-access.service';
import { Actor, sql, fail } from './workflow-policy';
import { pagination, parsePagination } from '../utils/pagination';

export type Source = 'finding' | 'problem' | 'dossier';
export type Origin = { source: Source; sourceId: string; revision: string; additional?: boolean };
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
function check(source: unknown, id: unknown, u: Actor): asserts source is Source {
  if (source !== 'problem' && source !== 'dossier' && source !== 'finding') fail('无效的风险来源', 400);
  if (id !== undefined && (typeof id !== 'string' || !uuid.test(id))) fail('来源编号无效', 400);
  const resource = source === 'problem' ? 'problems' : source === 'dossier' ? 'product_dossiers' : 'findings';
  if (!u.permissions[resource]?.includes('read') || !u.permissions.risks?.includes('read'))
    fail('无权读取风险来源', 403);
}
export async function checkOrigin(origin: Origin, u: Actor) {
  if (!origin || !origin.sourceId) fail('风险来源不完整', 400);
  check(origin.source, origin.sourceId, u);
  if (origin.source === 'finding') fail('请从不符合项升级风险', 400);
  if (origin.source === 'problem') await access.accountProblemOrNotFound(origin.sourceId, u);
  else await access.dossierOrNotFound(origin.sourceId, u);
}
async function relations(source: Source, ids: string[], tx?: Transaction) {
  if (source === 'finding')
    return (
      await RiskFindingLink.findAll({ where: { findingId: { [Op.in]: ids } }, transaction: tx })
    ).map((r) => ({ source_id: r.findingId, risk_id: r.riskId }));
  const col = source === 'problem' ? 'problem_id' : 'dossier_id';
  return sql<{ source_id: string; risk_id: string }>(
    `SELECT ${col} AS source_id,risk_id FROM #.business_links WHERE ${col}=ANY($1::uuid[]) AND risk_id IS NOT NULL`,
    [ids],
    tx
  );
}
export async function linkedIds(source: unknown, id: unknown, u: Actor) {
  check(source, id, u);
  if (typeof id !== 'string') fail('请选择来源', 400);
  if (source === 'finding') await access.findingOrNotFound(id, u);
  else if (source === 'problem') await access.accountProblemOrNotFound(id, u);
  else await access.dossierOrNotFound(id, u);
  return (await relations(source, [id])).map((r) => r.risk_id);
}
const conclusions: Record<string, string> = {
  non_compliant: '不合规',
  conditionally_compliant: '有条件合规',
  compliant: '合规',
  not_assessed: '未评估',
};
const statuses: Record<string, string> = {
  PENDING: '待处理',
  PROCESSING: '处理中',
  RESOLVED: '已解决',
  AUTO_RESOLVED: '自动解决',
  IGNORED: '已忽略',
  FALSE_POSITIVE: '误报',
  open: '待处置',
  escalated: '已升级',
  resolved: '已解决',
  remediating: '整改中',
};
export async function identify(query: Record<string, unknown>, u: Actor, tx?: Transaction) {
  const { source, id } = query;
  check(source, id, u);
  const { page, pageSize } = parsePagination(query);
  const all = query.all === 'true' || !!id;
  const filter = id ? { id: String(id) } : {};
  const opts = {
    limit: pageSize,
    offset: (page - 1) * pageSize,
    transaction: tx,
    order: [
      ['createdAt', 'DESC'],
      ['id', 'ASC'],
    ] as [string, string][],
  };
  const pattern = { [Op.iLike]: '%' + String(query.keyword || '') + '%' };
  const search = (cols: string[]) =>
    query.keyword ? { [Op.or]: cols.map((key) => ({ [key]: pattern })) } : {};
  const negative = ['non_compliant', 'conditionally_compliant'];
  const result =
    source === 'problem'
      ? await Problem.findAndCountAll({
          ...opts,
          where: {
            [Op.and]: [
              await access.accountProblemScope(u),
              filter,
              search(['accountId', 'problemDescription']),
              all ? {} : { status: { [Op.in]: ['PENDING', 'PROCESSING'] } },
            ],
          },
        })
      : source === 'finding'
      ? await Finding.findAndCountAll({
          ...opts,
          where: {
            [Op.and]: [
              await access.findingScope(u),
              filter,
              search(['title', 'code']),
              all ? {} : { status: 'open', disposition: 'pending' },
            ],
          },
        })
      : await Dossier.findAndCountAll({
          ...opts,
          include: [
            {
              association: 'productVersion',
              attributes: ['version'],
              required: true,
              include: [{ association: 'product', attributes: ['name'], required: true }],
            },
          ],
          where: {
            [Op.and]: [
              await access.dossierScope(u),
              filter,
              search(['$productVersion.product.name$', '$productVersion.version$']),
              all
                ? {}
                : {
                    lifecycleStatus: 'confirmed',
                    isCurrentConfirmed: true,
                    complianceConclusion: { [Op.in]: negative },
                  },
            ],
          },
        });
  if (id && !result.rows.length) fail('来源不存在或不可访问', 404);
  const links = await relations(
    source,
    result.rows.map((r) => r.id),
    tx
  );
  const visible = links.length
    ? await RiskRecord.findAll({
        attributes: ['id', 'code', 'title', 'status'],
        where: { [Op.and]: [await access.riskScope(u), { id: { [Op.in]: links.map((l) => l.risk_id) } }] },
        transaction: tx,
      })
    : [];
  const escalatable = new Set(
    source === 'finding' && u.permissions.findings?.includes('escalate')
      ? (
          await Finding.findAll({
            attributes: ['id'],
            where: {
              [Op.and]: [
                await access.findingScope(u, 'escalate'),
                { id: { [Op.in]: result.rows.map((r) => r.id) } },
              ],
            },
            transaction: tx,
          })
        ).map((f) => f.id)
      : []
  );
  const byRisk = new Map(visible.map((r) => [r.id, r]));
  const bySource = new Map<string, RiskRecord[]>();
  for (const link of links) {
    const risk = byRisk.get(link.risk_id);
    if (!risk) continue;
    const related = bySource.get(link.source_id) || [];
    related.push(risk);
    bySource.set(link.source_id, related);
  }
  const items = result.rows.map((row) => {
    const r = row.toJSON() as any;
    const risks = bySource.get(r.id) || [];
    const revision = createHash('sha256')
      .update(JSON.stringify([r.id, r.updatedAt, r.lockVersion, risks.map((v) => v.id).sort()]))
      .digest('hex');
    const title =
      source === 'problem'
        ? '账户问题 · ' + r.accountId
        : source === 'finding'
        ? r.code + ' · ' + r.title
        : r.productVersion.product.name + ' · ' + r.productVersion.version + ' · R' + r.revisionNumber;
    const detail =
      source === 'problem'
        ? r.problemDescription
        : source === 'finding'
        ? r.description
        : conclusions[r.complianceConclusion];
    return {
      id: r.id,
      title,
      detail,
      revision,
      risks,
      status: source === 'dossier' ? conclusions[r.complianceConclusion] : statuses[r.status] || r.status,
      level:
        source === 'dossier'
          ? r.complianceConclusion === 'non_compliant'
            ? 'high'
            : 'medium'
          : String(r.severity).toLowerCase(),
      actionable:
        source === 'finding'
          ? escalatable.has(r.id) && r.disposition === 'pending' && r.status === 'open'
          : true,
    };
  });
  return { items, pagination: pagination(page, pageSize, result.count) };
}
export async function attachOrigin(origin: Origin, riskId: string, u: Actor, tx: Transaction) {
  const { source, sourceId } = origin;
  const table = source === 'problem' ? 'account_problems' : 'product_compliance_dossiers';
  await sql(`SELECT id FROM #.${table} WHERE id=$1 FOR UPDATE`, [sourceId], tx);
  const [current] = (await identify({ source, id: sourceId }, u, tx)).items;
  if (current.revision !== origin.revision) fail('来源或关联风险已变化，请刷新后核对');
  if (current.risks.length && origin.additional !== true) fail('该来源已有风险，请先核对关联记录');
  await sql(
    'INSERT INTO #.business_links(id,dossier_id,problem_id,risk_id,actor) VALUES($1,$2,$3,$4,$5) RETURNING id',
    [
      randomUUID(),
      source === 'dossier' ? sourceId : null,
      source === 'problem' ? sourceId : null,
      riskId,
      u.userId,
    ],
    tx
  );
}
