import { QueryTypes, Transaction } from 'sequelize';
import db from '../config/database';
import { getTenantStore } from '../middlewares/tenant';
import { AppError } from '../utils/http';
import { OperationType } from '../models';
import audit from './audit-log.service';

export type Actor = NonNullable<Express.Request['user']>;
export function fail(message: string, status = 409): never {
  throw new AppError(status, 'WORKFLOW_ERROR', message);
}
export function sql<T extends object = Record<string, any>>(
  query: string,
  bind: unknown[] = [],
  transaction?: Transaction,
) {
  const schema = getTenantStore()?.schema;
  if (!schema || !/^tenant_[a-z0-9_]+$/i.test(schema)) fail('租户上下文无效', 403);
  return db.query<T>(query.replace(/#\./g, `"${schema}".`), { type: QueryTypes.SELECT, bind, transaction });
}
export async function governed(date: Date, transaction?: Transaction) {
  const [row] = await sql('SELECT activated FROM #.assessment_policy', [], transaction);
  return !!row.activated && new Date(date) >= new Date(row.activated);
}
export async function record(user: Actor, id: string | null, details: string, transaction?: Transaction) {
  await audit.log(
    {
      userId: user.userId,
      operationType: OperationType.UPDATE,
      resourceType: 'assessment_workflow',
      resourceId: id,
      operationDetails: details,
      success: true,
    },
    transaction,
  );
}
