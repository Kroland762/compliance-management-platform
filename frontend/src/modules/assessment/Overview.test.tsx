import { test, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Overview from './Overview';

vi.mock('../workspace/Inbox', () => ({
  usePage: () => ({
    data: {
      projects: [{ id: '1', name: '测试项目', createdAt: '2026-12-18' }],
      departments: {},
      units: [{ taskId: '1', workflowStatus: 'reviewed', complianceStatus: 'compliant', controlDomain: '测试控制域' }],
      findings: [],
    },
  }),
}));

test('overview retains project results without domain breakdown', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
  render(<MemoryRouter><Overview /></MemoryRouter>);
  expect(screen.getByText('测试项目')).toBeVisible();
  expect(screen.getAllByText('复核进度')[0]).toBeVisible();
  expect(screen.getByText('1 / 0 / 0 / 0')).toBeVisible();
  expect(screen.queryByText(/控制域分布|测试控制域/)).toBeNull();
});
