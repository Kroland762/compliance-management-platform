import { createHash, randomUUID } from 'crypto';
import { join, dirname } from 'path';
import { Transaction } from 'sequelize';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { decrypt } from '../utils/crypto';
import { fileStorage } from './file-storage.service';
import { sql, fail, Actor } from './workflow-policy';
import access from './object-access.service';
import { QuestionItem, Finding, RiskRecord, RemediationAction } from '../models';
import { Op } from 'sequelize';

export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Section = Record<string, any>[];
export async function snapshot(id: string, kind: string, tx: Transaction) {
  const read = (query: string) => sql(query, [id], tx);
  if (kind === 'plan') {
    const [plan] = await read('SELECT * FROM #.assessment_plans WHERE id=$1 FOR UPDATE');
    if (!plan || plan.enabled) fail('请先停用计划');
    return { 计划: [plan] };
  }
  const [task] = await read(`SELECT t.id,t.name,t.status,t."assessmentTarget",t."templateId",t."lockVersion",
    t."assignedTo",t."departmentId",t."periodStart",t."periodEnd",q.name AS "标准",q.version AS "版本"
    FROM #.audit_tasks t JOIN #.questionnaire_templates q ON q.id=t."templateId" WHERE t.id=$1 FOR UPDATE OF t`);
  if (!task) fail('找不到评估项目', 404);
  const base = {
    项目: [task],
    范围: await read(`SELECT a.code,a.name,s."assetId",s."scopeStatus" FROM #.assessment_assets s
      JOIN #.assets a ON s."assetId"=a.id WHERE s."taskId"=$1 ORDER BY s.id`),
    审计员: await read('SELECT "auditorUserId" FROM #.assessment_auditors WHERE "taskId"=$1 ORDER BY id'),
    矩阵: await read('SELECT * FROM #.assessment_control_assets WHERE "taskId"=$1 ORDER BY id'),
  };
  if (kind === 'publish') {
    if (task.status !== 'preparing' || !base.范围.length || !base.审计员.length)
      fail('请核对项目状态、资产及审计员');
    return base;
  }
  if (!['pending_closure', 'closed'].includes(task.status)) fail('尚未进入待闭环阶段');
  const items = await read(`SELECT id,"sequenceNumber","controlDomain","controlPoint","currentStatusDescription",
    "complianceStatus","workflowStatus","reviewedBy","reviewedAt" FROM #.question_items WHERE "taskId"=$1 ORDER BY "sequenceNumber",id`);
  const findings = await read(
    'SELECT id,code,title,severity,status FROM #.findings WHERE "taskId"=$1 ORDER BY id',
  );
  if (
    !items.length ||
    items.some((i) => i.workflowStatus !== 'reviewed') ||
    findings.some((f) => !['resolved', 'cancelled'].includes(f.status))
  )
    fail('还有未复核单元或未解决发现');
  const actions = await read(`SELECT id,code,title,status FROM #.remediation_actions WHERE id IN (
    SELECT l."actionId" FROM #.risk_action_links l JOIN #.risk_records r ON r.id=l."riskId" WHERE r."taskId"=$1
    UNION SELECT l."actionId" FROM #.finding_action_links l JOIN #.findings f ON f.id=l."findingId" WHERE f."taskId"=$1) ORDER BY id`);
  const evidence = await sql(
    `SELECT id,"originalFilename",version,sha256,"questionItemId","remediationActionId" FROM #.evidence_files
    WHERE status='active' AND ("questionItemId"=ANY($1::uuid[]) OR "remediationActionId"=ANY($2::uuid[])) ORDER BY id`,
    [items.map((i) => i.id), actions.map((a) => a.id)],
    tx,
  );
  return {
    摘要: [
      {
        评估单元: items.length,
        符合: items.filter((i) => i.complianceStatus === 'compliant').length,
        发现: findings.length,
        整改: actions.length,
      },
    ],
    ...base,
    评估结果: items,
    发现: findings,
    整改: actions,
    证据: evidence,
    风险: await read(`SELECT r.id,r.code,r.title,r.status,r."riskLevel",a.scores FROM #.risk_records r
      LEFT JOIN LATERAL (SELECT scores FROM #.risk_assessments WHERE risk_id=r.id ORDER BY version DESC LIMIT 1) a ON true
      WHERE r."taskId"=$1 ORDER BY r.id`),
    审批历史: await read(`SELECT kind,applicant,reviewer,state,decided,reason FROM #.approval_requests
      WHERE task_id=$1 AND state<>'pending' ORDER BY created,id`),
  };
}

export async function checkReport(data: Record<string, Section>, user: Actor) {
  if (!user.permissions.export?.includes('create')) fail('缺少报告导出权限', 403);
  const scopes = [
    [data.评估结果, 'evaluations', QuestionItem, () => access.evaluationScope(user)],
    [data.发现, 'findings', Finding, () => access.findingScope(user)],
    [data.整改, 'remediation_actions', RemediationAction, () => access.remediationScope(user)],
    [data.风险, 'risks', RiskRecord, () => access.riskScope(user)],
  ] as const;
  for (const [rows, resource, model, scope] of scopes) {
    if (!rows.length) continue;
    if (
      !user.permissions[resource]?.includes('read') ||
      (await (model as typeof QuestionItem).count({
        where: { [Op.and]: [{ id: rows.map((r) => r.id) }, await scope()] },
      })) !== rows.length
    )
      fail('报告包含超出当前授权范围的记录', 403);
  }
}

export async function archive(request: Record<string, any>, tenant: string, tx: Transaction, staged: string[]) {
  const sections: Record<string, Section> = JSON.parse(decrypt(request.snapshot));
  const [next] = await sql(
    'SELECT coalesce(max(version),0)+1 AS v FROM #.assessment_archives WHERE task_id=$1',
    [request.task_id],
    tx,
  );
  const number = `AR-${request.task_id}-V${next.v}`;
  sections.发布信息 = [
    {
      报告编号: number,
      审批人: request.reviewer,
      申请人: request.applicant,
      批准时间: new Date().toISOString(),
      摘要: request.digest,
    },
  ];
  const book = new ExcelJS.Workbook();
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const chunks: Buffer[] = [];
  const pdf = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (b) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.font(join(dirname(require.resolve('@embedpdf/fonts-sc')), '../fonts/NotoSansHans-Regular.otf'));
  doc.fontSize(20).fillColor('#173c68').text('合规评估报告').fontSize(10).text(number);
  for (const [label, rows] of Object.entries(sections)) {
    doc.moveDown().fontSize(14).fillColor('#176392').text(label).fontSize(10).fillColor('#243247');
    const sheet = book.addWorksheet(label);
    const keys = Object.keys(rows[0] || {});
    sheet.columns = keys.map((k) => ({ header: k, width: 30 }));
    if (!rows.length) doc.text('无记录');
    for (const row of rows) {
      const cells = keys.map((k) => {
        const v = row[k];
        if (k === 'currentStatusDescription' && v) return decrypt(v);
        return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '—');
      });
      sheet.addRow(cells);
      doc.moveDown(0.4).text(keys.map((key, i) => key + ' · ' + cells[i]).join('    '));
    }
  }
  doc.end();
  const files: Record<string, unknown> = {};
  for (const [format, buffer] of Object.entries({
    pdf: await pdf,
    xlsx: Buffer.from(await book.xlsx.writeBuffer()),
  })) {
    const key = `tenants/${tenant}/reports/${randomUUID()}.${format}`;
    staged.push(key);
    await fileStorage.put(key, buffer);
    files[format] = { key, sha256: digest(buffer), name: number + '.' + format };
  }
  await sql(
    'INSERT INTO #.assessment_archives(id,task_id,version,files) VALUES($1,$2,$3,$4) RETURNING id',
    [request.id, request.task_id, next.v, JSON.stringify(files)],
    tx,
  );
}
