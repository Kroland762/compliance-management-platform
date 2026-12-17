import { Op, QueryTypes, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { getTenantStore } from '../middlewares/tenant';
import { OperationType, RiskRecord, User } from '../models';
import { encrypt, decrypt } from '../utils/crypto';
import { AppError } from '../utils/http';
import { assertLockVersion } from '../utils/optimistic-lock';
import audit from './audit-log.service';
import access from './object-access.service';

type Actor = NonNullable<Express.Request['user']>;
type Config = { likelihood: string[]; impact: string[]; cutoffs: number[] };
const levels = ['low', 'medium', 'high', 'critical'];
const stages = ['inherent', 'residual', 'target'];

function schema() {
  const name = getTenantStore()?.schema;
  if (!name || !/^tenant_[a-z0-9_]+$/i.test(name)) throw new AppError(403, 'FORBIDDEN', '缺少租户上下文');
  return `"${name}"`;
}

function invalid(message: string): never {
  throw new AppError(400, 'VALIDATION_ERROR', message);
}

export function validateConfig(input: Config): Config {
  function axis(values: string[]) {
    if (!Array.isArray(values) || values.length !== 5 ||
      values.some(v => typeof v !== 'string' || !v.trim() || v.trim().length > 30)) invalid('每个维度需要五个 1–30 字的名称');
    const labels = values.map(v => v.trim());
    if (new Set(labels).size !== 5) invalid('同一维度的名称不可重复');
    return labels;
  }
  const cutoffs = input?.cutoffs;
  if (!Array.isArray(cutoffs) || cutoffs.length !== 3 ||
    cutoffs.some((v, i) => !Number.isInteger(v) || v <= (cutoffs[i - 1] ?? 1) || v > 25)) invalid('等级起分须在 2–25 之间逐级递增');
  const products = Array.from({ length: 25 }, (_, i) => (i % 5 + 1) * (Math.floor(i / 5) + 1));
  if (cutoffs.some((v, i) => !products.some(p => p >= v && p < (cutoffs[i + 1] ?? 26)))) invalid('每个等级至少需要一个矩阵单元格');
  return { likelihood: axis(input.likelihood), impact: axis(input.impact), cutoffs };
}

export function calculateScores(input: Record<string, { likelihood: number; impact: number }>, config: Config) {
  return Object.fromEntries(stages.map(stage => {
    const { likelihood, impact } = input?.[stage] ?? {};
    if (![likelihood, impact].every(n => Number.isInteger(n) && n >= 1 && n <= 5)) invalid('可能性和影响须为 1–5 的整数');
    const score = likelihood * impact;
    return [stage, { likelihood, impact, score, level: levels[config.cutoffs.filter(c => score >= c).length] }];
  }));
}

export async function currentModel(transaction?: Transaction, publishing = false) {
  // The seed row is permanent. Serialize publication with assessments before reading the latest version.
  if (transaction) await sequelize.query(`SELECT version FROM ${schema()}.risk_scoring_models
    WHERE version = 1 FOR ${publishing ? 'UPDATE' : 'SHARE'}`, { transaction });
  const [model] = await sequelize.query<{ version: number; config: Config }>(
    `SELECT version, config FROM ${schema()}.risk_scoring_models ORDER BY version DESC LIMIT 1`,
    { transaction, type: QueryTypes.SELECT });
  return model;
}

export async function publishModel(input: Config, user: Actor, expected: number) {
  const config = validateConfig(input);
  return sequelize.transaction(async transaction => {
    const previous = await currentModel(transaction, true);
    assertLockVersion(previous.version, expected);
    const version = previous.version + 1;
    await sequelize.query(`INSERT INTO ${schema()}.risk_scoring_models(version, config, actor) VALUES ($1,$2,$3)`,
      { bind: [version, JSON.stringify(config), user.userId], transaction });
    await audit.log({ userId: user.userId, operationType: OperationType.UPDATE, resourceType: 'risk_scoring_model',
      operationDetails: `发布风险评分模型 V${version}`, success: true }, transaction);
    return { version, config };
  });
}

export async function latestAssessments(ids: string[]) {
  if (!ids.length) return new Map();
  const rows = await sequelize.query<{ id: string; version: number; scores: unknown }>(
    `SELECT DISTINCT ON (risk_id) risk_id AS id, version, scores FROM ${schema()}.risk_assessments
      WHERE risk_id = ANY($1::uuid[]) ORDER BY risk_id, version DESC`, { bind: [ids], type: QueryTypes.SELECT });
  return new Map(rows.map(r => [r.id, r]));
}

export async function history(id: string, user: Actor, before?: string) {
  await access.riskOrNotFound(id, user);
  const cursor = before === undefined ? 2147483647 : Number(before);
  if (!Number.isInteger(cursor) || cursor < 1 || cursor > 2147483647) invalid('无效版本号');
  const rows = await sequelize.query<{ rationale: string; version: number }>(
    `SELECT a.version, a.scores, a.rationale, a.actor_name AS "actorName", a.created_at AS "createdAt",
      a.model_version AS "modelVersion", m.config FROM ${schema()}.risk_assessments a
      JOIN ${schema()}.risk_scoring_models m ON m.version = a.model_version
      WHERE a.risk_id = $1 AND a.version < $2 ORDER BY a.version DESC LIMIT 10`,
    { type: QueryTypes.SELECT, bind: [id, cursor] });
  return rows.map(row => ({ ...row, rationale: decrypt(row.rationale) }));
}

export async function assess(id: string, input: { modelVersion: number; rationale: string; scores: Parameters<typeof calculateScores>[0] },
  user: Actor, expected: number) {
  const rationale = typeof input?.rationale === 'string' ? input.rationale.trim() : '';
  if (!rationale || rationale.length > 2000) invalid('请填写评估依据（最多 2000 字）');
  return sequelize.transaction(async transaction => {
    const risk = await RiskRecord.findOne({
      where: { [Op.and]: [{ id }, await access.riskScope(user), await access.riskScope(user, 'update')] },
      transaction, lock: transaction.LOCK.UPDATE,
    });
    if (!risk) throw new AppError(404, 'NOT_FOUND', '风险记录不存在');
    assertLockVersion(risk.lockVersion, expected);
    if (!['open', 'remediating', 'pending_verification', 'accepted'].includes(risk.status)) {
      throw new AppError(409, 'CONFLICT', '只能评估已确认且未关闭的风险');
    }
    const model = await currentModel(transaction);
    assertLockVersion(model.version, input.modelVersion);
    const scores = calculateScores(input.scores, model.config);
    const actor = await User.findByPk(user.userId, { transaction });
    const [result] = await sequelize.query<{ version: number }>(
      `INSERT INTO ${schema()}.risk_assessments(risk_id, version, model_version, actor, actor_name, scores, rationale)
       SELECT $1, COALESCE(MAX(version), 0) + 1, $2, $3, $4, $5, $6
       FROM ${schema()}.risk_assessments WHERE risk_id = $1 RETURNING version`,
      { transaction, type: QueryTypes.SELECT, bind: [id, model.version, user.userId, actor?.username ?? user.userId, JSON.stringify(scores), encrypt(rationale)] });
    await risk.update({ lockVersion: expected + 1 }, { transaction });
    await audit.log({ userId: user.userId, operationType: OperationType.CREATE, resourceType: 'risk',
      resourceId: id, departmentId: risk.ownerDepartmentId, success: true,
      operationDetails: `风险 ${risk.code} 评估 V${result.version}，评分模型 V${model.version}` }, transaction);
    return result;
  });
}
