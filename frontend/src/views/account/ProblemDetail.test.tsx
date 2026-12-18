import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { problemApi, type Problem } from '../../api/account';
import { useAuthStore } from '../../store/auth';
import ProblemDetail from './ProblemDetail';

vi.mock('../../api/account', () => ({
  problemApi: { get: vi.fn(), updateStatus: vi.fn() },
}));

const baseProblem: Problem = {
  id: 'problem-1', accountId: 'uj-001', accountName: 'UJ Alice',
  ruleId: 'rule-1', ruleName: '未启用 MFA', problemDescription: '未启用 MFA',
  severity: 'MEDIUM', status: 'AUTO_RESOLVED',
  firstDetectedAt: '2026-09-30T02:00:00Z', lastSeenAt: '2026-09-30T02:00:00Z',
  resolvedAt: '2026-09-30T02:10:00Z', resolutionNotes: '本轮审计不再触发',
  statusHistory: [],
};

describe('ProblemDetail status wording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false, media: query, addListener: vi.fn(), removeListener: vi.fn(),
        addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
      })),
    });
    useAuthStore.setState({
      user: {
        id: 'admin-1', username: 'admin', role: '管理员', roleIds: [],
        permissions: { problems: ['read', 'update'] }, permissionScopes: {}, departmentIds: [],
        email: null, mustChangePassword: false, isGlobalAdmin: false,
      },
    });
  });

  it('describes an automatically closed detection without claiming the account was fixed', async () => {
    vi.mocked(problemApi.get).mockResolvedValue({ data: baseProblem } as any);
    render(<ProblemDetail visible problemId="problem-1" onClose={vi.fn()} onStatusUpdated={vi.fn()} />);

    expect((await screen.findAllByText('复查关闭')).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('自动修复')).not.toBeInTheDocument();
    expect(screen.queryByText('AUTO_RESOLVED')).not.toBeInTheDocument();
  });

  it('labels an in-progress note as a status note', async () => {
    vi.mocked(problemApi.get).mockResolvedValue({
      data: { ...baseProblem, status: 'PROCESSING', resolvedAt: null, resolutionNotes: '正在核查' },
    } as any);
    render(<ProblemDetail visible problemId="problem-1" onClose={vi.fn()} onStatusUpdated={vi.fn()} />);

    expect(await screen.findByText('状态备注')).toBeInTheDocument();
    expect(screen.queryByText('解决备注')).not.toBeInTheDocument();
  });
});
