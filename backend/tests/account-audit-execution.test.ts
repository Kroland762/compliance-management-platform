import { afterEach, describe, expect, test, vi } from 'vitest';
import { Op } from 'sequelize';
import sequelize from '../src/config/database';
import {
  AccountAuditTask, AccountData, AuditRule, DataSource, ExecutionStatus,
  ProblemAccount, ProblemStatus, ProblemStatusHistory, TaskExecution,
} from '../src/models/account';
import auditTaskService from '../src/services/account/auditTask.service';
import ruleEngineService from '../src/services/account/ruleEngine.service';

afterEach(() => vi.restoreAllMocks());

function setupExecution() {
  const taskUpdate = vi.fn().mockResolvedValue(undefined);
  const executionUpdate = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(AccountAuditTask, 'findByPk').mockResolvedValue({
    id: 'task-1', sourceId: 'source-1', selectedRules: ['rule-1'], update: taskUpdate,
  } as any);
  vi.spyOn(TaskExecution, 'findOne').mockResolvedValue(null);
  vi.spyOn(TaskExecution, 'update').mockResolvedValue([0] as any);
  vi.spyOn(TaskExecution, 'create').mockResolvedValue({
    id: 'execution-1', attempt: 1, update: executionUpdate,
  } as any);
  vi.spyOn(DataSource, 'findByPk').mockResolvedValue({ id: 'source-1', status: 'ACTIVE' } as any);
  vi.spyOn(AccountData, 'count').mockResolvedValue(1);
  vi.spyOn(AccountData, 'findAll').mockResolvedValue([{ accountId: 'shared-user' }] as any);
  vi.spyOn(AuditRule, 'findAll').mockResolvedValue([]);
  vi.spyOn(sequelize, 'transaction').mockImplementation(async (callback: any) => callback({}));
  return { taskUpdate, executionUpdate };
}

describe('account audit execution result integrity', () => {
  test('carries the evaluated import-row name into a new problem snapshot', async () => {
    vi.spyOn(AccountData, 'findAll').mockResolvedValue([{
      toJSON: () => ({ id: 'hot-1', accountId: 'shared-user', accountName: 'Original name' }),
    }] as any);
    vi.spyOn(AuditRule, 'findAll').mockResolvedValue([{
      id: 'rule-1', conditionLogic: {}, severity: 'HIGH', name: 'Rule',
    }] as any);
    vi.spyOn(ruleEngineService, 'evaluateRule').mockResolvedValue({ matched: true, details: 'matched' } as any);

    const results = await ruleEngineService.evaluateBatch(['shared-user'], ['rule-1'], 'source-1');

    expect(results[0]).toMatchObject({ accountId: 'shared-user', accountName: 'Original name', accountDataId: 'hot-1' });
  });

  test('fails a rule evaluation without closing an old finding or reporting success', async () => {
    const { taskUpdate, executionUpdate } = setupExecution();
    vi.spyOn(ruleEngineService, 'evaluateBatch').mockRejectedValue(new Error('不支持的运算符: unknown'));
    const problems = vi.spyOn(ProblemAccount, 'findAll');

    await expect(auditTaskService.executeTaskScheduled('task-1', 'run-1', 'worker-1'))
      .rejects.toThrow('不支持的运算符: unknown');

    expect(problems).not.toHaveBeenCalled();
    expect(taskUpdate).not.toHaveBeenCalled();
    expect(executionUpdate).toHaveBeenCalledWith(expect.objectContaining({
      status: ExecutionStatus.FAILED,
    }));
    expect(executionUpdate).not.toHaveBeenCalledWith(expect.objectContaining({
      status: ExecutionStatus.SUCCESS,
    }));
  });

  test('does not auto-close a finding when its account or enabled rule was not evaluated', async () => {
    setupExecution();
    vi.spyOn(ruleEngineService, 'evaluateBatch').mockResolvedValue([]);
    const previousUpdate = vi.fn().mockResolvedValue(undefined);
    const previous = {
      id: 'problem-1', taskId: 'task-1', accountId: 'shared-user', ruleId: 'rule-1',
      status: ProblemStatus.PENDING, update: previousUpdate,
    };
    vi.spyOn(ProblemAccount, 'findAll').mockResolvedValue([previous] as any);
    const history = vi.spyOn(ProblemStatusHistory, 'create');

    const result = await auditTaskService.executeTaskScheduled('task-1', 'run-2', 'worker-1');

    expect(result).toMatchObject({ status: 'SUCCESS', autoResolved: 0 });
    expect(previousUpdate).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
  });

  test('auto-closes only a finding that was evaluated and no longer matches', async () => {
    setupExecution();
    vi.spyOn(ruleEngineService, 'evaluateBatch').mockResolvedValue([{
      accountId: 'shared-user', accountDataId: 'hot-1', ruleId: 'rule-1',
      ruleName: '未启用 MFA', severity: 'HIGH', matched: false, description: '',
    }]);
    const previousUpdate = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(ProblemAccount, 'findAll').mockResolvedValue([{
      id: 'problem-1', taskId: 'task-1', accountId: 'shared-user', ruleId: 'rule-1',
      status: ProblemStatus.PENDING, update: previousUpdate,
    }] as any);
    const history = vi.spyOn(ProblemStatusHistory, 'create').mockResolvedValue({} as any);

    const result = await auditTaskService.executeTaskScheduled('task-1', 'run-resolved', 'worker-1');

    expect(result).toMatchObject({ status: 'SUCCESS', autoResolved: 1 });
    expect(previousUpdate).toHaveBeenCalledWith(expect.objectContaining({
      status: ProblemStatus.AUTO_RESOLVED,
    }), expect.anything());
    expect(history).toHaveBeenCalledTimes(1);
  });

  test('does not suppress a finding because another data source has the same account ID', async () => {
    setupExecution();
    vi.spyOn(ruleEngineService, 'evaluateBatch').mockResolvedValue([{
      accountId: 'shared-user', accountName: 'Original name', accountDataId: 'hot-1', ruleId: 'rule-1',
      ruleName: '未启用 MFA', severity: 'HIGH', matched: true, description: '触发规则',
    }]);
    const sameSourceTasks = vi.spyOn(AccountAuditTask, 'findAll').mockResolvedValue([]);
    const problems = vi.spyOn(ProblemAccount, 'findAll').mockResolvedValue([]);
    const createProblem = vi.spyOn(ProblemAccount, 'create').mockResolvedValue({ id: 'new-problem' } as any);
    vi.spyOn(ProblemStatusHistory, 'create').mockResolvedValue({} as any);

    const result = await auditTaskService.executeTaskScheduled('task-1', 'run-3', 'worker-1');

    expect(sameSourceTasks).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ sourceId: 'source-1' }),
    }));
    expect(problems).toHaveBeenCalledTimes(1);
    expect(createProblem).toHaveBeenCalledTimes(1);
    expect(createProblem).toHaveBeenCalledWith(expect.objectContaining({
      accountId: 'shared-user', accountNameSnapshot: 'Original name',
    }), expect.anything());
    expect(result).toMatchObject({ newProblems: 1, skippedCrossTask: 0 });
  });

  test('limits cross-task deduplication to tasks from the same source', async () => {
    setupExecution();
    vi.spyOn(ruleEngineService, 'evaluateBatch').mockResolvedValue([{
      accountId: 'shared-user', accountDataId: 'hot-1', ruleId: 'rule-1',
      ruleName: '未启用 MFA', severity: 'HIGH', matched: true, description: '触发规则',
    }]);
    vi.spyOn(AccountAuditTask, 'findAll').mockResolvedValue([{ id: 'same-source-task' }] as any);
    const problemLookup = vi.spyOn(ProblemAccount, 'findAll').mockResolvedValue([]);
    vi.spyOn(ProblemAccount, 'create').mockResolvedValue({ id: 'new-problem' } as any);
    vi.spyOn(ProblemStatusHistory, 'create').mockResolvedValue({} as any);

    await auditTaskService.executeTaskScheduled('task-1', 'run-4', 'worker-1');

    const crossTaskWhere = (problemLookup.mock.calls[1][0] as any).where;
    expect(crossTaskWhere.taskId[Op.in]).toEqual(['same-source-task']);
  });
});

describe('rule configuration validation', () => {
  test('rejects an unsupported operator before saving a custom rule', async () => {
    const create = vi.spyOn(AuditRule, 'create');
    await expect(ruleEngineService.createRule({
      name: 'invalid', severity: 'HIGH' as any,
      conditionLogic: { field: 'mfaEnabled', operator: 'unknown' },
    })).rejects.toThrow('无效的规则条件或运算符');
    expect(create).not.toHaveBeenCalled();
  });

  test('rejects an invalid branch even when another branch would short-circuit it', async () => {
    await expect(ruleEngineService.evaluateRule({ mfaEnabled: true }, {
      conditionLogic: { operator: 'OR', conditions: [
        { field: 'mfaEnabled', operator: 'eq', value: true },
        { field: 'mfaEnabled', operator: 'unknown' },
      ] },
    })).rejects.toThrow('无效的规则条件或运算符');
  });
});
