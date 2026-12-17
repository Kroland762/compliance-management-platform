import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import apiClient from '../api/client';
import useIdleTimeout from './useIdleTimeout';

const { logout, navigate } = vi.hoisted(() => ({ logout: vi.fn(), navigate: vi.fn() }));
vi.mock('../store/auth', () => ({ useAuthStore: () => logout }));
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));
vi.mock('../api/client', () => ({ default: { get: vi.fn() } }));

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('skips platform settings and applies the tenant timeout before the next interaction', async () => {
  vi.useFakeTimers();
  vi.mocked(apiClient.get).mockResolvedValue({ data: { idleTimeoutMinutes: 1 } } as any);
  const { rerender } = renderHook((id: string | null) => useIdleTimeout(id), { initialProps: null as string | null });
  expect(apiClient.get).not.toHaveBeenCalled();
  rerender('tenant');
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(logout).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(logout).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledWith('/login');
});
