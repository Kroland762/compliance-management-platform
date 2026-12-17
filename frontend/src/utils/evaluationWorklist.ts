export type PendingCategory = 'to_fill' | 'returned' | 'to_submit';
export type WorklistMode = 'mine' | 'all';
export type PendingCounts = Record<PendingCategory, number>;
export interface WorklistSummary {
  counts: PendingCounts;
  domains: Array<{ name: string; total: number; counts: PendingCounts }>;
}
export const pendingLabels: Record<PendingCategory, string> = {
  to_fill: '待填写', returned: '退回待修改', to_submit: '待提交',
};

export function pendingCategory(item: any): PendingCategory | undefined {
  if (item.workflowStatus === 'returned') return 'returned';
  if (!['pending', 'in_progress'].includes(item.workflowStatus)) return undefined;
  return String(item.currentStatusDescription || '').trim() ? 'to_submit' : 'to_fill';
}

export function nextEvaluationStep(item: any, dirty: boolean) {
  if (item.workflowStatus === 'returned') return '请修改现状说明并重新提交';
  if (dirty) return '填写内容尚未保存，请点击提交';
  if (pendingCategory(item) === 'to_fill') return '请填写现状说明';
  if (pendingCategory(item) === 'to_submit') return '已填写，请提交复核';
  return item.workflowStatus === 'submitted' ? '已提交，等待复核' : '已完成复核';
}
