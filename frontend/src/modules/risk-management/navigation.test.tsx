import { expect, it } from 'vitest';
import { riskMenu, riskQueues } from './navigation';

it.each([
  [['risks:read','product_dossiers:read'], ['dashboard','identification','risks'], []],
  [['risks:read'], ['dashboard', 'risks'], []],
  [['remediation_actions:read'], ['actions', 'work-items'], ['remediate']],
  [['risks:read', 'risks:confirm', 'risks:verify', 'remediation_actions:read'],
    ['dashboard', 'risks', 'actions', 'work-items'], ['riskConfirm', 'remediate', 'verify']],
  [['risks:create'], ['risks/new'], []],
  [['evaluations:read'], [], []],
])('limits risk pages and personal queues for %j', (grants, pages, queues) => {
  const can = (resource: string, action: string) => grants.includes(resource + ':' + action);
  expect(riskMenu(can).map(item => item.key)).toEqual(pages.map(page => '/risk-management/' + page));
  expect(riskQueues(can)).toEqual(queues);
});
