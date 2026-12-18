import ExcelJS from 'exceljs';
import { Op } from 'sequelize';
import { RiskFindingLink, ProductComplianceDossier, RiskRecord, RemediationAction } from '../models';
import Problem from '../models/account/ProblemAccount';
import access from './object-access.service';
import { reviewDay, riskSummary } from './risk-dashboard.service';
import { Actor, sql } from './workflow-policy';

const statuses = {
  draft: '草稿', pending_confirmation: '待确认', open: '已识别', remediating: '整改中',
  pending_verification: '待验证', closed: '已关闭', accepted: '已接受', cancelled: '已取消',
};

function table(book: ExcelJS.Workbook, name: string, headers: string[]) {
  const sheet = book.addWorksheet(name);
  sheet.columns = headers.map(header => ({ header, width: /标题|原因|来源|编号/.test(header) ? 40 : 20 }));
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: sheet.getCell(1, headers.length).address };
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF175775' } };
  return sheet;
}

export async function addRiskReports(
  book: ExcelJS.Workbook, user: Actor, risks: RiskRecord[], actions: RemediationAction[],
  tasks: Map<string, string>, members: Map<string, string>, management: boolean,
) {
  const today = reviewDay();
  const cutoff = new Date(Date.parse(today) + 30 * 86400000).toISOString().slice(0, 10);
  const accepted = risks.filter(r => r.status === 'accepted').sort((a, b) =>
    String(a.reviewDueDate).localeCompare(String(b.reviewDueDate)));
  if (management) {
    const { counts } = await riskSummary(user, true);
    const summary = table(book, '管理摘要', ['指标', '数量', '统计口径']);
    summary.getColumn(3).width = 64;
    summary.addRows([
      ['风险总数', counts.total, '当前可见风险，不含已取消'],
      ['高及严重风险', counts.severe, '含已关闭，按台账等级'],
      ['未整改风险', counts.unresolved, '含接受后复评逾期的风险'],
      ['待确认风险', counts.confirmation],
      ['已接受风险', accepted.length],
      ['复评逾期', accepted.filter(r => r.reviewDueDate && String(r.reviewDueDate) < today).length, today + ' 之前'],
      ['即将复评', accepted.filter(r => r.reviewDueDate && String(r.reviewDueDate) >= today && String(r.reviewDueDate) <= cutoff).length, today + ' 至 ' + cutoff],
    ]);
    if (counts.overdue !== null) {
      summary.addRows([
        ['未完成整改', actions.filter(a => !['completed', 'cancelled'].includes(a.status)).length, '全部可见行动，含待验证，不含已取消'],
        ['已完成整改', actions.filter(a => a.status === 'completed').length],
        ['逾期整改', counts.overdue, '未完成整改的子集'],
        ['待验证整改', counts.verification, '未完成整改的子集'],
      ]);
    } else summary.addRow(['整改进展', '无查看权限']);
    const focus = table(book, '重点风险', ['风险编号', '标题', '等级', '状态', '负责人', '期限']);
    for (const r of risks) {
      if (['critical', 'high'].includes(r.riskLevel))
        focus.addRow([r.code, r.title, r.riskLevel === 'critical' ? '严重' : '高', statuses[r.status], members.get(r.ownerUserId), r.dueDate]);
    }
  }
  const reviews = table(book, '风险接受', ['风险编号', '标题', '接受原因', '接受人', '复评日期', '复评提示']);
  for (const r of accepted) {
    const day = r.reviewDueDate ? String(r.reviewDueDate) : '';
    reviews.addRow([r.code, r.title, r.acceptanceReason, members.get(r.acceptedBy || ''), day,
      !day ? '未设置' : day < today ? '已逾期' : day === today ? '今日' : day <= cutoff ? '30天内' : '后续']);
  }

  const refs = table(book, '跨模块来源', ['风险编号', '模块', '来源名称', '来源编号']);
  const codes = new Map(risks.map(r => [r.id, r.code]));
  for (const r of risks) {
    if (r.taskId && tasks.has(r.taskId)) refs.addRow([r.code, '合规评估', tasks.get(r.taskId), r.taskId]);
  }
  if (!risks.length) return;
  if (user.permissions.findings?.includes('read')) {
    const findings = await RiskFindingLink.findAll({
      where: { riskId: [...codes.keys()] },
      include: [{ association: 'finding', required: true, attributes: ['code', 'title'], where: await access.findingScope(user) }],
    });
    for (const link of findings) {
      const finding = link.get('finding') as {code: string; title: string};
      refs.addRow([codes.get(link.riskId), '评估不符合项', finding.code + ' ' + finding.title, link.findingId]);
    }
  }
  const links = await sql('SELECT risk_id, dossier_id, problem_id FROM #.business_links WHERE risk_id=ANY($1::uuid[])', [[...codes.keys()]]);
  const names = new Map<string, string>();
  if (user.permissions.problems?.includes('read')) {
    const rows = await Problem.findAll({
      attributes: ['id', 'accountId'],
      where: { [Op.and]: [await access.accountProblemScope(user), { id: links.map(l => l.problem_id).filter(Boolean) }] },
    });
    rows.forEach(r => names.set(r.id, r.accountId));
    for (const l of links) if (names.has(l.problem_id)) refs.addRow([codes.get(l.risk_id), '账户审计', names.get(l.problem_id), l.problem_id]);
  }
  if (user.permissions.product_dossiers?.includes('read')) {
    names.clear();
    const rows = await ProductComplianceDossier.findAll({
      where: { [Op.and]: [await access.dossierScope(user), { id: links.map(l => l.dossier_id).filter(Boolean) }] },
      include: [{ association: 'productVersion', attributes: ['version'], include: [{ association: 'product', attributes: ['name'] }] }],
    });
    for (const row of rows) {
      const { productVersion: v } = row.get({ plain: true }) as any;
      names.set(row.id, [v?.product?.name, v?.version, '修订 ' + row.revisionNumber].filter(Boolean).join(' '));
    }
    for (const l of links) if (names.has(l.dossier_id)) refs.addRow([codes.get(l.risk_id), '产品合规', names.get(l.dossier_id), l.dossier_id]);
  }
}
