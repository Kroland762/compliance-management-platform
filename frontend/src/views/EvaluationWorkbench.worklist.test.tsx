import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../api/client';
import { useAuthStore } from '../store/auth';
import EvaluationWorkbench from './EvaluationWorkbench';

vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../components/FilePreviewModal', () => ({ default: () => null }));

type Row = ReturnType<typeof row>;
function row(id: string, domain: string, status = 'in_progress', description = '', assignedTo = 'member-1') {
  return {
    id, sequenceNumber: id, controlPoint: `控制项 ${id}`, controlDomain: domain,
    templateDataSnapshot: { sequenceNumber: id, controlPoint: `控制项 ${id}`, controlDomain: domain, extraData: {} },
    workflowStatus: status, complianceStatus: 'not_assessed', assignedTo,
    assignee: { userId: assignedTo, displayName: assignedTo }, currentStatusDescription: description,
    assets: [], evidenceFiles: [], historyCount: 0, lockVersion: 0,
  };
}
let rows: Row[];
const domainNames = ['治理域', '技术域', '人员域', ''];
function category(item: Row) {
  if (item.assignedTo !== 'member-1') return undefined;
  if (item.workflowStatus === 'returned') return 'returned';
  if (item.workflowStatus !== 'pending' && item.workflowStatus !== 'in_progress') return undefined;
  return item.currentStatusDescription.trim() ? 'to_submit' : 'to_fill';
}
function counts(items: Row[]) {
  return {
    to_fill: items.filter((item) => category(item) === 'to_fill').length,
    returned: items.filter((item) => category(item) === 'returned').length,
    to_submit: items.filter((item) => category(item) === 'to_submit').length,
  };
}
function mount() {
  return render(<MemoryRouter initialEntries={['/assessments/task-1/workbench']}>
    <Routes><Route path="/assessments/:id/workbench" element={<EvaluationWorkbench />} /></Routes>
  </MemoryRouter>);
}
function evaluationRequests() {
  return vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === '/tasks/task-1/evaluations')
    .map(([, config]) => config!.params);
}

describe('EvaluationWorkbench personal worklist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn().mockImplementation((media) => ({
      matches: false, media, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
      removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })) });
    useAuthStore.setState({ user: {
      id: 'member-1', username: 'member', email: null, role: '填写人', roleIds: [],
      permissions: { evaluations: ['read', 'answer', 'submit'] }, permissionScopes: {}, departmentIds: [],
      mustChangePassword: false, isGlobalAdmin: false,
    } });
    rows = [
      row('governance', '治理域', 'reviewed', '已完成'),
      row('fill', '技术域'), row('ready', '技术域', 'in_progress', '已经实施'),
      row('returned', '技术域', 'returned', '需要补充'),
      row('other', '技术域', 'in_progress', '', 'member-2'),
      row('personnel', '人员域'), row('ungrouped', ''),
    ];
    vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
      if (url === '/tasks/task-1') return { data: { id: 'task-1', name: '待办体验评估', columnSchemaSnapshot: [] } } as any;
      if (url === '/tasks/task-1/assets') return { data: { items: [] } } as any;
      if (url === '/tasks/task-1/evaluations/filter-options') return { data: { controlDomains: domainNames, dynamicColumns: {} } } as any;
      if (url === '/tasks/task-1/evaluations') {
        const params = config?.params || {};
        const selected = rows.filter((item) => params.worklist === 'all' || Boolean(category(item)))
          .filter((item) => !params.pendingCategory || category(item) === params.pendingCategory);
        const page = params.page || 1;
        const pageSize = params.pageSize || 20;
        return { data: {
          items: selected.slice((page - 1) * pageSize, page * pageSize).map((item) => ({ ...item })),
          pagination: { page, pageSize, total: selected.length },
          summary: { unfilteredTotal: rows.length, worklist: {
            counts: counts(rows), domains: domainNames.map((name) => ({ name,
              total: selected.filter((item) => item.controlDomain === name).length,
              counts: counts(rows.filter((item) => item.controlDomain === name)),
            })),
          } },
        } } as any;
      }
      if (String(url).startsWith('/evaluations/')) return { data: { ...rows.find((item) => url === `/evaluations/${item.id}`) } } as any;
      throw new Error(`Unexpected GET ${url}`);
    });
    vi.mocked(apiClient.post).mockImplementation(async (url) => {
      const item = rows.find((candidate) => url === `/evaluations/${candidate.id}/submit`);
      if (!item) throw new Error(`Unexpected POST ${url}`);
      item.workflowStatus = 'submitted';
      item.lockVersion += 1;
      return { data: { ...item } } as any;
    });
  });

  it('shows my pending rows in one table in their original cross-domain order', async () => {
    const { container } = mount();
    await screen.findByText('控制项 fill');
    expect(evaluationRequests()[0]).toMatchObject({ worklist: 'mine', page: 1 });
    expect(evaluationRequests().every((params) => !Object.hasOwn(params, 'worklistDomain'))).toBe(true);
    expect(container.querySelectorAll('.ant-collapse-header')).toHaveLength(0);
    expect(screen.queryByText('控制项 other')).not.toBeInTheDocument();
    expect(screen.queryByText('控制项 governance')).not.toBeInTheDocument();
    expect(screen.getAllByText(/^控制项 /).map((item) => item.textContent)).toEqual([
      '控制项 fill', '控制项 ready', '控制项 returned', '控制项 personnel', '控制项 ungrouped',
    ]);
    expect(container.querySelectorAll('.evaluation-workbench-row-domain')).toHaveLength(4);
    expect(screen.getAllByText('请填写现状说明')).toHaveLength(3);
    expect(screen.getByText('已填写，请提交复核')).toBeInTheDocument();
    expect(screen.getByText(/未记录具体审核意见/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '待填写 3 项' })).toBeInTheDocument();
    expect(container.querySelectorAll('.evaluation-workbench-table')).toHaveLength(1);
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent?.trim()).filter(Boolean)).toEqual([
      '序号', '评估点与要求', '关联资产', '责任人', '现状说明', '本次证据',
      '历史回答与证据', '符合性结论', '不符合项描述', '严重度', '状态', '流程操作',
    ]);
  });

  it('filters a category and switches to all visible rows in the same table', async () => {
    mount();
    await screen.findByText('控制项 fill');
    fireEvent.click(screen.getByRole('button', { name: '退回待修改 1 项' }));
    await waitFor(() => expect(screen.queryByText('控制项 fill')).not.toBeInTheDocument());
    expect(await screen.findByText('控制项 returned')).toBeInTheDocument();
    expect(evaluationRequests().at(-1)).toMatchObject({ worklist: 'mine', pendingCategory: 'returned' });
    fireEvent.click(screen.getByRole('button', { name: '全部可见条目' }));
    await screen.findByText('控制项 governance');
    expect(screen.getByText('控制项 other')).toBeInTheDocument();
    expect(evaluationRequests().at(-1)).toMatchObject({ worklist: 'all' });
    expect(evaluationRequests().at(-1).pendingCategory).toBeUndefined();
  });

  it('uses global pagination across domains without domain-specific requests', async () => {
    rows = [rows[0], ...Array.from({ length: 21 }, (_, index) => row(`technical-${index + 1}`, '技术域')),
      row('personnel', '人员域'), row('ungrouped', '')];
    mount();
    await screen.findByText('控制项 technical-1');
    expect(screen.queryByText('控制项 technical-21')).not.toBeInTheDocument();
    expect(screen.queryByText('控制项 personnel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle('2'));
    await screen.findByText('控制项 technical-21');
    expect(screen.queryByText('控制项 technical-1')).not.toBeInTheDocument();
    expect(screen.getByText('控制项 personnel')).toBeInTheDocument();
    expect(screen.getByText('控制项 ungrouped')).toBeInTheDocument();
    expect(evaluationRequests().at(-1)).toMatchObject({ page: 2, pageSize: 20 });
    expect(evaluationRequests().every((params) => !Object.hasOwn(params, 'worklistDomain'))).toBe(true);
  }, 20_000);

  it('retains a submitted row while updating counts until explicit filtering', async () => {
    mount();
    await screen.findByText('控制项 ready');
    const readyRow = screen.getByText('控制项 ready').closest('tr')!;
    fireEvent.click(within(readyRow).getByRole('button', { name: /提\s*交/ }));
    await screen.findByRole('button', { name: '待提交 0 项' });
    expect(screen.getByText('控制项 ready')).toBeInTheDocument();
    expect(within(readyRow).getByText('已提交，等待复核')).toBeInTheDocument();
    expect(within(readyRow).queryByRole('button', { name: /提\s*交/ })).not.toBeInTheDocument();
    expect(apiClient.get).toHaveBeenCalledWith('/evaluations/ready');
    fireEvent.click(screen.getByRole('button', { name: '我的待处理项' }));
    await waitFor(() => expect(screen.queryByText('控制项 ready')).not.toBeInTheDocument());
    expect(await screen.findByText('控制项 fill')).toBeInTheDocument();
  });
});
