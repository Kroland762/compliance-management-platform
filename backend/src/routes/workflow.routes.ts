import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { Transaction } from 'sequelize';
import { asyncHandler } from '../utils/http';
import { authorize } from '../middlewares/auth';
import { encrypt, decrypt } from '../utils/crypto';
import { parseExpectedLockVersion, assertLockVersion } from '../utils/optimistic-lock';
import { pagination, parsePagination } from '../utils/pagination';
import { Actor, fail, sql, record, governed } from '../services/workflow-policy';
import { archive, checkReport, digest, snapshot } from '../services/assessment-archive';
import { fileStorage } from '../services/file-storage.service';
import idem from '../services/idempotency.service';
import members from '../services/member-context.service';
import access from '../services/object-access.service';
import scope from '../services/assessment-scope.service';
import lifecycle from '../services/task-lifecycle.service';
import schedule from '../services/account/cronScheduler.service';
import plans from '../services/assessment-plan.service';
import notifications from '../services/notification.service';
import { AssessmentPlan, NotificationType, QuestionItem, User } from '../models';

const router = Router();
const approval = { plan: 'approve', publish: 'approve_publish', report: 'approve_report' };
type Kind = keyof typeof approval;
function kindOf(k: unknown): Kind {
  if (k !== 'plan' && k !== 'publish' && k !== 'report') fail('无效审批类型', 400);
  return k;
}
const resource = (kind: Kind) => (kind === 'plan' ? 'assessment_plans' : 'tasks');
const submitRight = (kind: Kind) => (kind === 'publish' ? 'publish' : 'update');
async function actor(userId: string): Promise<Actor> {
  const ctx = await members.resolve(userId);
  const account = await User.findByPk(userId);
  if (!ctx || !account?.isActive) fail('用户已停用', 403);
  return {
    ...ctx,
    userId,
    memberId: ctx.member.id,
    isGlobalAdmin: false,
    username: account.username,
    role: '',
    tokenKind: 'tenant',
    sessionId: '',
    mustChangePassword: account.mustChangePassword,
  };
}
async function allowed(kind: Kind, id: string, user: Actor, review = false) {
  const right = review ? approval[kind] : submitRight(kind);
  const perms = user.permissions[resource(kind)];
  if (!perms?.includes('read') || !perms.includes(right)) fail('缺少审批或申请权限', 403);
  if (kind === 'plan') {
    await access.assessmentPlanOrNotFound(id, user);
    return access.assessmentPlanOrNotFound(id, user, right);
  }
  const task = await access.taskOrNotFound(id, user);
  if (!(await governed(task.createdAt))) fail('此项目沿用原工作流');
  if (!review && kind === 'publish') await access.taskOrNotFound(id, user, 'update');
  return access.taskOrNotFound(id, user, right);
}
async function candidates(kind: Kind) {
  return sql(
    `SELECT DISTINCT m."userId" AS id,m."displayName" AS name FROM #.tenant_members m
    JOIN #.member_roles mr ON m.id=mr."memberId" JOIN #.roles r ON r.id=mr."roleId"
    JOIN public.users u ON u.id=m."userId"
    WHERE m.status='active' AND u.is_active AND jsonb_exists(r.permissions->$1::text,$2) ORDER BY name`,
    [resource(kind), approval[kind]],
  );
}
async function readiness() {
  const result: Record<string, number> = {};
  for (const kind of ['plan', 'publish', 'report'] as const) {
    const reviewers = await candidates(kind);
    const submitters = await sql(
      `SELECT DISTINCT m."userId" AS id FROM #.tenant_members m
      JOIN #.member_roles mr ON m.id=mr."memberId" JOIN #.roles r ON r.id=mr."roleId"
      JOIN public.users u ON u.id=m."userId" WHERE m.status='active' AND u.is_active
      AND jsonb_exists(r.permissions->$1::text,$2)`,
      [resource(kind), submitRight(kind)],
    );
    result[kind] = reviewers.filter((r) => submitters.some((s) => s.id !== r.id)).length;
  }
  return result;
}
export function mutation(
  name: string,
  run: (req: Request, tx: Transaction, files: string[]) => Promise<Record<string, unknown>>,
) {
  return asyncHandler(async (req: Request, res: Response) => {
    const staged: string[] = [];
    let result;
    try {
      result = await idem.execute(
        name,
        idem.requireKey(req.header('Idempotency-Key')),
        req.user!.userId,
        { params: req.params, body: req.body, version: req.header('If-Match') },
        (tx) => run(req, tx, staged),
      );
    } catch (e) {
      await Promise.allSettled(staged.map((key) => fileStorage.delete(key)));
      throw e;
    }
    res.json({ success: true, data: result.value });
  });
}
router.get(
  '/assessment-drafts/:id',
  authorize('evaluations', 'answer'),
  asyncHandler(async (req, res) => {
    const u = req.user!;
    const item = await access.evaluationOrNotFound(req.params.id, u, 'answer');
    const [row] = await sql(
      'SELECT payload,revision,source_version FROM #.assessment_drafts WHERE question_id=$1 AND actor=$2',
      [item.id, u.userId],
    );
    res.json({
      success: true,
      data: {
        revision: row?.revision || 0,
        text: row?.source_version === item.lockVersion ? decrypt(row.payload) : undefined,
      },
    });
  }),
);
router.put(
  '/assessment-drafts/:id',
  authorize('evaluations', 'answer'),
  mutation('assessment.draft', async (req, tx) => {
    const u = req.user!;
    await access.evaluationOrNotFound(req.params.id, u, 'answer');
    const item = await QuestionItem.findByPk(req.params.id, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (
      !item ||
      item.assignedTo !== u.userId ||
      !['pending', 'returned', 'in_progress'].includes(item.workflowStatus)
    )
      fail('此行不可编辑');
    assertLockVersion(item.lockVersion, parseExpectedLockVersion(req));
    if (typeof req.body.text !== 'string' || !req.body.text.trim() || req.body.text.length > 20000)
      fail('请填写有效的草稿内容', 400);
    const [prev] = await sql(
      'SELECT revision FROM #.assessment_drafts WHERE question_id=$1 AND actor=$2',
      [item.id, u.userId],
      tx,
    );
    assertLockVersion(prev?.revision || 0, req.body.revision);
    const [row] = await sql(
      `INSERT INTO #.assessment_drafts VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(question_id,actor) DO UPDATE SET revision=$4,payload=$5,source_version=$3 RETURNING revision`,
      [item.id, u.userId, item.lockVersion, req.body.revision + 1, encrypt(req.body.text)],
      tx,
    );
    await record(u, item.id, '保存个人评估草稿', tx);
    return row;
  }),
);
router.get(
  '/approvals/config',
  asyncHandler(async (req, res) => {
    const [config] = await sql('SELECT activated FROM #.assessment_policy');
    res.json({
      success: true,
      data: {
        ...config,
        counts: req.user!.permissions.settings?.includes('update') ? await readiness() : undefined,
      },
    });
  }),
);
router.post(
  '/approvals/activate',
  authorize('settings', 'update'),
  mutation('workflow.activate', async (req, tx) => {
    if (Object.values(await readiness()).some((n) => !n)) fail('请先配置独立审批人');
    const [row] = await sql(
      'UPDATE #.assessment_policy SET activated=clock_timestamp(),actor=$1 WHERE activated IS NULL RETURNING activated',
      [req.user!.userId],
      tx,
    );
    if (!row) fail('审批已启用');
    await record(req.user!, null, '启用评估审批', tx);
    return row;
  }),
);
router.get(
  '/approvals/candidates',
  asyncHandler(async (req, res) => {
    const kind = kindOf(req.query.kind);
    const id = String(req.query.id);
    const target = await allowed(kind, id, req.user!);
    const options = [];
    for (const r of await candidates(kind)) {
      if (r.id === req.user!.userId) continue;
      try {
        await allowed(kind, id, await actor(r.id), true);
        options.push(r);
      } catch (e: any) {
        if (![403, 404].includes(e.statusCode)) throw e;
      }
    }
    res.json({ success: true, data: { options, version: target.lockVersion } });
  }),
);
router.post(
  '/approvals',
  mutation('workflow.submit', async (req, tx) => {
    const kind = kindOf(req.body.kind);
    const { id, reviewer } = req.body;
    const user = req.user!;
    if (user.userId === reviewer || !(await governed(new Date(), tx))) fail('审批未启用或不能自审');
    const target = await allowed(kind, id, user);
    if (
      kind === 'report' &&
      req.body.correction !== undefined &&
      (typeof req.body.correction !== 'string' || req.body.correction.length > 3000)
    )
      fail('更正说明无效', 400);
    const approver = await actor(reviewer);
    await allowed(kind, id, approver, true);
    const data: any = await snapshot(id, kind, tx);
    const version = (data.计划 || data.项目)[0].lockVersion;
    assertLockVersion(version, parseExpectedLockVersion(req));
    if (kind === 'report') {
      await checkReport(data, user);
      await checkReport(data, approver);
    }
    const material = JSON.stringify(data);
    if (kind === 'report' && data.项目[0].status === 'closed') {
      if (!req.body.correction?.trim()) fail('请填写更正说明', 400);
      data.更正说明 = [{ 说明: req.body.correction.trim() }];
    }
    const raw = JSON.stringify(data);
    const pending = await sql(
      `SELECT id,digest FROM #.approval_requests WHERE kind=$1 AND coalesce(task_id,plan_id)=$2 AND state='pending'`,
      [kind, id],
      tx,
    );
    if (pending.length) {
      if (pending[0].digest === digest(material)) fail('已有待审批申请');
      await sql(
        "UPDATE #.approval_requests SET state='expired',decided=now(),version=version+1 WHERE id=$1 RETURNING id",
        [pending[0].id],
        tx,
      );
    }
    const rid = randomUUID();
    await sql(
      `INSERT INTO #.approval_requests(id,kind,plan_id,task_id,title,applicant,reviewer,snapshot,digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [
        rid,
        kind,
        kind === 'plan' ? id : null,
        kind === 'plan' ? null : id,
        target.name || id,
        user.userId,
        reviewer,
        encrypt(raw),
        digest(material),
      ],
      tx,
    );
    await notifications.create(
      {
        userId: reviewer,
        taskId: kind === 'plan' ? null : id,
        type: NotificationType.APPROVAL_PENDING,
        title: '评估申请待审批',
        content: target.name || id,
      },
      tx,
    );
    await record(user, id, '提交审批 ' + kind + ' ' + rid, tx);
    return { id: rid };
  }),
);
router.get(
  '/approvals',
  asyncHandler(async (req, res) => {
    const mine = req.query.mine === 'true';
    const { page, pageSize } = parsePagination(req.query);
    const where = mine ? 'applicant=$1' : "reviewer=$1 AND state='pending'";
    const rows = await sql(
      `SELECT id,title,kind,plan_id,task_id,created,state,decided,version,reason,count(*) OVER()::int AS total
    FROM #.approval_requests WHERE ${where} ORDER BY created DESC,id LIMIT $2 OFFSET $3`,
      [req.user!.userId, pageSize, (page - 1) * pageSize],
    );
    res.json({
      success: true,
      data: { items: rows, pagination: pagination(page, pageSize, rows[0]?.total || 0) },
    });
  }),
);
router.get(
  '/approvals/:id',
  asyncHandler(async (req, res) => {
    const [r] = await sql('SELECT * FROM #.approval_requests WHERE id=$1 AND (reviewer=$2 OR applicant=$2)', [
      req.params.id,
      req.user!.userId,
    ]);
    if (!r) fail('申请不存在', 404);
    await allowed(kindOf(r.kind), r.task_id || r.plan_id, req.user!, r.reviewer === req.user!.userId);
    const data = JSON.parse(decrypt(r.snapshot));
    if (r.kind === 'report') {
      await checkReport(data, req.user!);
      for (const row of data.评估结果)
        if (row.currentStatusDescription) row.currentStatusDescription = decrypt(row.currentStatusDescription);
    }
    res.json({ success: true, data });
  }),
);
function decide(withdraw: boolean) {
  return mutation(withdraw ? 'workflow.withdraw' : 'workflow.decision', async (req, tx, files) => {
    const [r] = await sql('SELECT * FROM #.approval_requests WHERE id=$1 FOR UPDATE', [req.params.id], tx);
    const user = req.user!;
    if (!r || (withdraw ? r.applicant : r.reviewer) !== user.userId) fail('申请不存在', 404);
    if (r.state !== 'pending') fail('申请已处理');
    assertLockVersion(r.version, parseExpectedLockVersion(req));
    const kind = kindOf(r.kind);
    const id = r.plan_id || r.task_id;
    let state = withdraw ? 'withdrawn' : req.body.decision;
    const reason = String(req.body.reason || '')
      .trim()
      .slice(0, 2000);
    if (!withdraw && !['approved', 'rejected'].includes(state)) fail('无效决定', 400);
    if (state === 'rejected' && !reason) fail('请填写退回原因', 400);
    if (!withdraw) await allowed(kind, id, user, true);
    if (state === 'approved') {
      const applicant = await actor(r.applicant);
      await allowed(kind, id, applicant);
      const data: any = await snapshot(id, kind, tx);
      if (digest(JSON.stringify(data)) !== r.digest) state = 'expired';
      else if (kind === 'publish') await scope.publish(id, applicant, tx);
      else if (kind === 'plan') {
        const plan = await AssessmentPlan.findByPk(id, { transaction: tx });
        if (!plan) fail('计划不存在', 404);
        await plans.validate(plan.toJSON() as any, applicant);
        await plan.update({ enabled: true, lockVersion: plan.lockVersion + 1 }, { transaction: tx });
        await schedule.registerResourceJob('assessment_plan', id, plan.cronExpression, tx);
      } else {
        await checkReport(data, user);
        await checkReport(data, applicant);
        await archive(r, req.tenant!.id, tx, files);
        await lifecycle.closeAssessment(id, user.userId, tx);
      }
    }
    await sql(
      'UPDATE #.approval_requests SET state=$2,reason=$3,decided=now(),version=version+1 WHERE id=$1 RETURNING id',
      [r.id, state, reason],
      tx,
    );
    await notifications.create(
      {
        userId: withdraw ? r.reviewer : r.applicant,
        taskId: r.task_id,
        type: NotificationType.APPROVAL_RESULT,
        title: '评估审批进度更新',
        content: r.title + ' · ' + state,
      },
      tx,
    );
    await record(user, id, kind + ' 审批 ' + r.id + ' ' + state, tx);
    return { state };
  });
}
router.post('/approvals/:id/decision', decide(false));
router.post('/approvals/:id/withdraw', decide(true));
router.get(
  '/assessment-plans/:id/revisions',
  authorize('assessment_plans', 'read'),
  asyncHandler(async (req, res) => {
    const plan = await access.assessmentPlanOrNotFound(req.params.id, req.user!);
    const revisions = await sql(
      'SELECT id,state,reason,created,decided,snapshot FROM #.approval_requests WHERE plan_id=$1 ORDER BY created DESC',
      [plan.id],
    );
    res.json({
      success: true,
      data: {
        revisions: revisions.map((r) => ({ ...r, snapshot: JSON.parse(decrypt(r.snapshot)).计划[0] })),
        plan: await plans.detail(plan.id, req.user!),
      },
    });
  }),
);
router.get(
  '/assessment-reports',
  authorize('tasks', 'read'),
  asyncHandler(async (req, res) => {
    const ids = await access.accessibleTaskIds(req.user!);
    const { page, pageSize } = parsePagination(req.query);
    const items = await sql(
      `SELECT a.task_id AS id,r.title,count(*)::int AS versions,max(a.published) AS published,count(*) OVER()::int AS total
    FROM #.assessment_archives a JOIN #.approval_requests r USING(id)
    WHERE ($1::uuid[] IS NULL OR a.task_id=ANY($1)) AND r.title ILIKE $2
    GROUP BY a.task_id,r.title ORDER BY published DESC,a.task_id LIMIT $3 OFFSET $4`,
      [ids, '%' + String(req.query.keyword || '') + '%', pageSize, (page - 1) * pageSize],
    );
    res.json({ success: true, data: { items, pagination: pagination(page, pageSize, items[0]?.total || 0) } });
  }),
);
router.get(
  '/assessment-reports/:id/versions',
  authorize('tasks', 'read'),
  asyncHandler(async (req, res) => {
    await access.taskOrNotFound(req.params.id, req.user!);
    const versions = await sql(
      `SELECT a.id,a.version,a.published,r.reviewer,a.files FROM #.assessment_archives a
    JOIN #.approval_requests r USING(id) WHERE a.task_id=$1 ORDER BY a.version DESC`,
      [req.params.id],
    );
    res.json({
      success: true,
      data: versions.map((v) => ({ ...v, files: { pdf: v.files.pdf.sha256, xlsx: v.files.xlsx.sha256 } })),
    });
  }),
);
router.get(
  '/assessment-reports/:id/download/:format',
  authorize('tasks', 'read'),
  authorize('export', 'create'),
  asyncHandler(async (req, res) => {
    const [r] = await sql(
      'SELECT a.*,r.snapshot FROM #.assessment_archives a JOIN #.approval_requests r USING(id) WHERE a.id=$1',
      [req.params.id],
    );
    if (!r || !['pdf', 'xlsx'].includes(req.params.format)) fail('报告不存在', 404);
    await access.taskOrNotFound(r.task_id, req.user!);
    await checkReport(JSON.parse(decrypt(r.snapshot)), req.user!);
    const f = r.files[req.params.format];
    const chunks: Buffer[] = [];
    for await (const chunk of fileStorage.createReadStream(f.key)) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    if (digest(bytes) !== f.sha256) fail('归档校验失败');
    await record(req.user!, r.task_id, '下载报告 ' + f.name);
    res.attachment(f.name).send(bytes);
  }),
);
export default router;
