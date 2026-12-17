import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskApi } from '../../api/account';
import { useAuthStore } from '../../store/auth';
import TaskHistory from './TaskHistory';

vi.mock('../../api/account', () => ({
  taskApi: { get: vi.fn(), executions: vi.fn(), execute: vi.fn() },
}));

function renderHistory() {
  return render(
    <MemoryRouter initialEntries={['/account-audit/tasks/other-task/history']}>
      <Routes>
        <Route path="/account-audit/tasks/:id/history" element={<TaskHistory />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TaskHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false, media: query,
        addListener: vi.fn(), removeListener: vi.fn(),
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    useAuthStore.setState({
      user: {
        id: 'auditor-1', username: 'auditor', role: '审计员', roleIds: [],
        permissions: { account_tasks: ['read', 'execute'] }, permissionScopes: {}, departmentIds: [],
        email: null, mustChangePassword: false, isGlobalAdmin: false,
      },
    });
  });

  it('shows an access failure instead of infinite loading or an executable action', async () => {
    vi.mocked(taskApi.get).mockRejectedValue({ error: { message: '审计任务不存在' } });
    vi.mocked(taskApi.executions).mockRejectedValue({ error: { message: '无权查看执行历史' } });

    renderHistory();

    expect(await screen.findByText('审计任务不存在')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '无法查看任务' })).toBeInTheDocument();
    expect(screen.queryByText('加载中...')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /立即执行/ })).not.toBeInTheDocument();
    expect(screen.queryByText('暂无执行记录')).not.toBeInTheDocument();
  });

  it('does not present a failed history request as an empty history', async () => {
    vi.mocked(taskApi.get).mockResolvedValue({ data: { id: 'other-task', name: '审计任务', status: 'ACTIVE' } } as any);
    vi.mocked(taskApi.executions).mockRejectedValue({ error: { message: '获取执行历史失败' } });

    renderHistory();

    expect(await screen.findByText('审计任务')).toBeInTheDocument();
    expect(screen.getByText('执行历史加载失败')).toBeInTheDocument();
    expect(screen.getByText('获取执行历史失败')).toBeInTheDocument();
    expect(screen.queryByText('暂无执行记录')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('加载中...')).not.toBeInTheDocument());
  });
});
