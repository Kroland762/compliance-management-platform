import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../api/client';
import { useAuthStore } from '../../store/auth';
import Configuration from './Configuration';

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../../components/lookups', () => ({ LookupSelect: () => null }));

describe('product questionnaire configuration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false, media: query, addListener: vi.fn(), removeListener: vi.fn(),
        addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
      })),
    });
    useAuthStore.setState({ user: {
      id: 'admin', username: 'admin', email: null, role: '管理员', roleIds: [],
      permissions: { product_compliance_config: ['read', 'create', 'update', 'retire'] },
      permissionScopes: {}, departmentIds: [], mustChangePassword: false, isGlobalAdmin: false,
    } });
    vi.mocked(apiClient.get).mockImplementation(async (url) => ({ data: url.endsWith('/questionnaires') ? [{
      id: 'draft-1', seriesKey: 'privacy', name: '原问卷', version: '1.0', status: 'draft',
      questions: [{ stableKey: 'question-1', title: '原问题', questionType: 'boolean', required: true, options: [] }],
    }] : [] }) as any);
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} } as any);
  });

  it('lets an editor save a draft and shows its activation action', async () => {
    const user = userEvent.setup();
    render(<Configuration />);
    await user.click(await screen.findByRole('tab', { name: '问卷模板版本' }));
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const name = screen.getByRole('textbox', { name: '问卷名称' });
    await user.clear(name);
    await user.type(name, '修订问卷');
    await user.click(screen.getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith(
      '/product-compliance/config/questionnaires/draft-1',
      expect.objectContaining({ name: '修订问卷', questions: [expect.objectContaining({ stableKey: 'question-1' })] }),
    ));
    expect(screen.getByRole('button', { name: '启用' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '启用' }));
    const prompt = await screen.findByText('启用后题目内容不可再修改，确认？');
    const confirm = prompt.closest('.ant-popconfirm')?.querySelector<HTMLButtonElement>('.ant-popconfirm-buttons .ant-btn-primary');
    expect(confirm).toBeTruthy();
    await user.click(confirm!);
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/product-compliance/config/questionnaires/draft-1', { status: 'active' }));
  });
});
