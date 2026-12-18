import { governed,fail } from './workflow-policy';
import cron from 'node-cron';
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import {
  Asset, TenantMember, TenantMemberStatus,
  AssessmentPlan,
  AssessmentPlanExecution,
  AssessmentPlanExecutionStatus,
  Department,
  NotificationType,
  OperationType,
  QuestionTemplate,
  QuestionnaireTemplate,
} from '../models';
import { AppError } from '../utils/http';
import { pagination, parsePagination } from '../utils/pagination';
import cronSchedulerService from './account/cronScheduler.service';
import assessmentScopeService from './assessment-scope.service';
import auditLogService from './audit-log.service';
import notificationService from './notification.service';
import objectAccessService from './object-access.service';
import taskService from './task.service';

type RequestUser = NonNullable<Express.Request['user']>;

interface PlanInput {
  name: string;
  templateId: string;
  assessmentType: string;
  defaultDepartmentId: string;
  cronExpression: string;
  timeZone?: string;
  scopeSnapshot: Array<{ assetId: string }>;
  matrixSnapshot: Array<{
    controlPointId: string;
    assetId: string;
    assignedTo: string;
    responsibleDepartmentId: string;
  }>;
  lockVersion?: number; oneTime?: boolean; deadlineDays?: number;
  enabled?: boolean;
}

class AssessmentPlanService {
  async validate(input: PlanInput, user: RequestUser) {
    if (!input.name?.trim() || !cron.validate(input.cronExpression)) {
      throw new AppError(400, 'VALIDATION_ERROR', '计划名称或 Cron 表达式无效');
    }
    if (!input.scopeSnapshot?.length || !input.matrixSnapshot?.length) {
      throw new AppError(400, 'VALIDATION_ERROR', '计划必须保存资产范围和矩阵快照');
    }
    const assetIds = [...new Set(input.scopeSnapshot.map((entry) => entry.assetId))];
    const controlIds = [...new Set(input.matrixSnapshot.map((entry) => entry.controlPointId))];
    const [template, department, assets, controls] = await Promise.all([
      QuestionnaireTemplate.findByPk(input.templateId),
      Department.findOne({ where: { id: input.defaultDepartmentId, status: 'active' } }),
      Asset.findAll({
        where: {
          id: { [Op.in]: assetIds },
          status: 'active',
          ...(await objectAccessService.assetScope(user, 'read') as object),
        },
      }),
      QuestionTemplate.findAll({ where: { id: { [Op.in]: controlIds }, templateId: input.templateId } }),
    ]);
    if (!template || !department || assets.length !== assetIds.length || controls.length !== controlIds.length) {
      throw new AppError(404, 'NOT_FOUND', '计划引用的标准、部门、资产或控制项无效');
    }
    if (input.matrixSnapshot.some((entry) => !assetIds.includes(entry.assetId))) {
      throw new AppError(400, 'VALIDATION_ERROR', '矩阵引用了范围外资产');
    }
  }

  async list(query: Record<string, unknown>, user: RequestUser) {
    const { page, pageSize } = parsePagination(query as any);
    const where: any = await objectAccessService.assessmentPlanScope(user, 'read');
    if (query.enabled !== undefined) where.enabled = query.enabled === 'true';
    const { rows, count } = await AssessmentPlan.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    return { items: rows, pagination: pagination(page, pageSize, count) };
  }

  async detail(id: string, user: RequestUser) {
    const plan = await AssessmentPlan.findOne({
      where: { id, ...(await objectAccessService.assessmentPlanScope(user, 'read') as object) },
      include: [{ association: 'executions', limit: 20, order: [['triggerTime', 'DESC']] }],
    });
    if (!plan) throw new AppError(404, 'NOT_FOUND', '周期评估计划不存在');
    return plan;
  }

  async create(input: PlanInput, user: RequestUser) {
    await this.validate(input, user);
    const plan = await AssessmentPlan.create({
      templateId:input.templateId,assessmentType:input.assessmentType,defaultDepartmentId:input.defaultDepartmentId,
      cronExpression:input.cronExpression,scopeSnapshot:input.scopeSnapshot,matrixSnapshot:input.matrixSnapshot,
      oneTime:input.oneTime,deadlineDays:input.deadlineDays,
      name: input.name.trim(),
      timeZone: input.timeZone || 'Asia/Shanghai',
      enabled: !(await governed(new Date())) && input.enabled !== false,
      createdBy: user.userId,
    });
    if (plan.enabled) await cronSchedulerService.registerResourceJob('assessment_plan', plan.id, plan.cronExpression);
    await auditLogService.log({
      userId: user.userId,
      operationType: OperationType.CREATE,
      resourceType: 'assessment_plan',
      resourceId: plan.id,
      operationDetails: `创建周期评估计划 ${plan.name}`,
      success: true,
      departmentId: plan.defaultDepartmentId,
    });
    return plan;
  }

  async update(id: string, input: Partial<PlanInput>, user: RequestUser) {
    const plan = await objectAccessService.assessmentPlanOrNotFound(id, user, 'update');
    const merged = { ...plan.toJSON(), ...input } as PlanInput;
    await this.validate(merged, user);
    const protectedPlan=await governed(new Date());
    const changing=Object.keys(input).some(key=>key!=='enabled' && key!=='lockVersion');
    if(protectedPlan && !changing && input.enabled) fail('请提交计划审批');
    if(protectedPlan && input.lockVersion!==plan.lockVersion) fail('计划版本已更新');
    const [changed]=await AssessmentPlan.update({
      name:merged.name.trim(),templateId:merged.templateId,assessmentType:merged.assessmentType,
      defaultDepartmentId:merged.defaultDepartmentId,cronExpression:merged.cronExpression,
      oneTime:merged.oneTime,deadlineDays:merged.deadlineDays,scopeSnapshot:merged.scopeSnapshot,
      matrixSnapshot:merged.matrixSnapshot,enabled:merged.enabled,
      ...(protectedPlan?{enabled:false}:{}),
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      lockVersion: plan.lockVersion + 1,
    },{where:{id,lockVersion:plan.lockVersion}});
    if(!changed) fail('计划版本已更新');
    await plan.reload();
    if (plan.enabled) await cronSchedulerService.registerResourceJob('assessment_plan', plan.id, plan.cronExpression);
    else await cronSchedulerService.unregisterResourceJob('assessment_plan', plan.id);
    return plan;
  }

  async trigger(id: string, user: RequestUser) {
    await objectAccessService.assessmentPlanOrNotFound(id, user, 'execute');
    const key = `manual:${id}:${crypto.randomUUID()}`;
    return this.executeScheduled(id, key, `manual:${user.userId}`);
  }

  async executeScheduled(planId: string, idempotencyKey: string, workerId: string) {
    const plan = await AssessmentPlan.findByPk(planId);
    if (!plan || !plan.enabled) throw new AppError(404, 'NOT_FOUND', '周期评估计划不存在或已停用');
    const reservation = await sequelize.transaction(async (transaction) => {
      await sequelize.query(
        'SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))',
        {
          replacements: { key: `assessment-plan:${idempotencyKey}` },
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      const locked=await AssessmentPlan.findByPk(planId,{transaction,lock:transaction.LOCK.UPDATE});
      if(!locked || locked.lockVersion!==plan.lockVersion || !locked.enabled) fail('计划已变化');
      const existing = await AssessmentPlanExecution.findOne({
        where: { idempotencyKey },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (existing) return { execution: existing, replayed: true };
      if(plan.oneTime) await locked.update({enabled:false},{transaction});
      const execution = await AssessmentPlanExecution.create({
        planId,
        triggerTime: new Date(),
        idempotencyKey,
        workerId,
        status: AssessmentPlanExecutionStatus.RUNNING,
      }, { transaction });
      return { execution, replayed: false };
    });
    if (reservation.replayed) return reservation.execution;
    const execution = reservation.execution;
    if(plan.oneTime) await cronSchedulerService.unregisterResourceJob('assessment_plan',plan.id);
    try {
      const assetIds = plan.scopeSnapshot.map((entry: any) => entry.assetId);
      const activeCount = await Asset.count({ where: { id: { [Op.in]: assetIds }, status: 'active' } });
      const people=[...new Set([plan.createdBy,...plan.matrixSnapshot.map(e=>String(e.assignedTo))])];
      const available=await TenantMember.count({where:{userId:people,status:TenantMemberStatus.ACTIVE}});
      if (activeCount !== assetIds.length || available!==people.length) {
        await execution.update({
          status: AssessmentPlanExecutionStatus.REQUIRES_ATTENTION,
          errorMessage: '计划包含已归档资产或不可用成员',
        });
        await notificationService.create({
          userId: plan.createdBy,
          taskId: null,
          type: NotificationType.ASSESSMENT_PLAN_ATTENTION,
          title: '周期评估计划需要处理',
          content: `${plan.name} 的资产范围已变化，请更新计划快照`,
        }).catch(() => undefined);
        return execution;
      }
      const internalUser = {
        userId: plan.createdBy,
        memberId: null,
        tenantId: null,
        roleIds: [],
        identitySessionVersion: 0,
        memberSessionVersion: 0,
        isGlobalAdmin: true,
        permissions: {},
        permissionScopes: {},
        departmentIds: [plan.defaultDepartmentId],
        primaryDepartmentId: plan.defaultDepartmentId,
      } as any;
      const task = await taskService.createTask({
        templateId: plan.templateId,
        assessmentType: plan.assessmentType,
        name: `${plan.name} ${new Date().toISOString().slice(0, 10)}`,
        assessmentTarget: plan.name,
        departmentId: plan.defaultDepartmentId,
        createdBy: plan.createdBy,
      });
      await task.update({periodStart:new Date(),periodEnd:new Date(Date.now()+plan.deadlineDays*86400000)});
      await assessmentScopeService.replaceAssets(task.id, assetIds, internalUser);
      await assessmentScopeService.replaceMatrix(task.id, plan.matrixSnapshot as any, internalUser);
      await execution.update({
        taskId: task.id,
        status: AssessmentPlanExecutionStatus.SUCCESS,
        errorMessage: null,
      });
      await notificationService.create({
        userId: plan.createdBy,
        taskId: task.id,
        type: NotificationType.TASK_ASSIGNED,
        title: '周期评估草稿已创建',
        content: `${plan.name} 已按快照创建草稿，请确认范围和人员后发布`,
      }).catch(() => undefined);
      return execution;
    } catch (error) {
      await execution.update({
        status: AssessmentPlanExecutionStatus.FAILED,
        errorMessage: error instanceof Error ? error.message.slice(0, 1000) : '计划执行失败',
      });
      throw error;
    }
  }
}

export default new AssessmentPlanService();
