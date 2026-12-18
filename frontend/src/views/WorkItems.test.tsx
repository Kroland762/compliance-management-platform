import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../api/client';
import WorkItems from './WorkItems';

vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe('WorkItems', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('matchMedia', () => ({
      matches: false, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows a retryable error instead of an empty business state when loading fails', async () => {
    vi.mocked(apiClient.get)
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({ data: { fill: [], review: [], remediate: [], verify: [], counts: {} } } as any);

    render(<MemoryRouter><WorkItems /></MemoryRouter>);

    expect(await screen.findByText('待办加载失败')).toBeInTheDocument();
    expect(screen.queryByText('暂无待办')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(2));
    expect(await screen.findAllByText('暂无待办')).toHaveLength(1);
  });

  it('opens the first populated queue, searches every asset and opens the submitted control', async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: {
      review: [{ id: 'e1', taskId: 'project', sequenceNumber: 'A.1', controlPoint: '访问控制',
        assets: [{ code: 'A', name: '主站' }, { code: 'B', name: '备站' }],
        reviewClaimedBy: 'me', workflowStatus: 'submitted' }],
    } } as any);
    function CurrentUrl() {
      const location = useLocation();
      return <output>{location.pathname}{location.search}</output>;
    }
    render(<MemoryRouter><WorkItems /><CurrentUrl /></MemoryRouter>);
    expect(await screen.findByText('A · 主站、B · 备站')).toBeVisible();
    const search = screen.getByRole('textbox', { name: '搜索待办' });
    await userEvent.type(search, 'missing');
    expect(within(screen.getByRole('tabpanel')).getByText('本分类没有匹配的待办')).toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, '备站');
    await userEvent.click(screen.getByRole('button', { name: '去复核' }));
    const url = new URL(screen.getByRole('status').textContent!, 'http://localhost');
    expect(url.pathname).toBe('/assessments/project/workbench');
    expect(url.searchParams.get('worklist')).toBe('all');
    expect(JSON.parse(url.searchParams.get('filters')!)).toEqual({
      itemId: 'e1', sequenceNumber: 'A.1', workflowStatuses: ['submitted'],
    });
    expect(apiClient.get).toHaveBeenCalledTimes(1);
  });

  it('respects an explicit empty queue when other work is available', async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: { fill: [{ id: 'e2' }] } } as any);
    render(<MemoryRouter initialEntries={['/work-items?tab=verify']}><WorkItems /></MemoryRouter>);
    expect(await screen.findByRole('tab', { name: '待验证 0', selected: true })).toBeVisible();
    expect(screen.getByText('暂无待办')).toBeVisible();
  });
});
