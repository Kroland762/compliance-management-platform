export const queues = ['riskConfirm', 'fill', 'review', 'remediate', 'verify'] as const;
export type Queue = typeof queues[number];
export const queueLabels: Record<Queue, string> = {
  riskConfirm: '待确认风险', fill: '待填写', review: '待复核', remediate: '待整改', verify: '待验证',
};

export function canOpenWorkItems(can: (resource: string, action: string) => boolean) {
  return can('evaluations', 'read') || can('remediation_actions', 'read')
    || can('risks', 'confirm') || can('risks', 'verify');
}

export function assetLabels(item: any): string[] {
  const assets = item.assets?.length ? item.assets : [item.asset];
  return assets.map((asset: any) => [asset?.code, asset?.name].filter(Boolean).join(' · ')).filter(Boolean);
}

export function matchesWorkItem(item: any, term: string): boolean {
  if (!term) return true;
  return [item.task?.name, item.sequenceNumber, item.controlPoint, item.code, item.title,
    ...assetLabels(item), ...(item.riskLinks || []).map((link: any) => link.risk?.code),
    ...(item.findingLinks || []).map((link: any) => link.finding?.code)]
    .some((value) => String(value ?? '').toLowerCase().includes(term));
}

export function evaluationUrl(item: any, review = false) {
  const params = new URLSearchParams({
    worklist: review ? 'all' : 'mine',
    filters: JSON.stringify({
      itemId: item.id,
      sequenceNumber: item.sequenceNumber,
      ...(review && { workflowStatuses: ['submitted'] }),
    }),
  });
  return `/assessments/${item.taskId}/workbench?${params}`;
}
