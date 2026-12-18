import { useEffect, useRef } from 'react';
import { useAuthStore } from '../store/auth';
import { useNavigate } from 'react-router-dom';
import apiClient from '../api/client';

const DEFAULT_IDLE_TIMEOUT = 3 * 60 * 60 * 1000; // 3 小时默认

export default function useIdleTimeout(tenantId?: string | null) {
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutMsRef = useRef<number>(DEFAULT_IDLE_TIMEOUT);

  useEffect(() => {
    let mounted = true;
    let lastActivity = Date.now();
    timeoutMsRef.current = DEFAULT_IDLE_TIMEOUT;

    const schedule = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        logout();
        navigate('/login');
      }, Math.max(0, lastActivity + timeoutMsRef.current - Date.now()));
    };

    const resetTimer = () => {
      lastActivity = Date.now();
      schedule();
    };

    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach(e => window.addEventListener(e, resetTimer));

    // 初始加载配置 + 监听配置更新事件
    const controller = new AbortController();
    if (tenantId !== null) {
      void apiClient.get('/settings/session', { signal: controller.signal }).then((res: any) => {
        if (controller.signal.aborted || !res.data?.idleTimeoutMinutes) return;
        timeoutMsRef.current = res.data.idleTimeoutMinutes * 60 * 1000;
        schedule();
      }).catch(() => { /* Keep the default timer when settings are unavailable. */ });
    }

    const handleSettingsUpdate = (e: CustomEvent) => {
      if (e.detail?.idleTimeoutMinutes && mounted) {
        controller.abort();
        timeoutMsRef.current = e.detail.idleTimeoutMinutes * 60 * 1000;
        resetTimer(); // 重置计时器
      }
    };

    window.addEventListener('security-settings-updated', handleSettingsUpdate as EventListener);

    resetTimer();

    return () => {
      mounted = false;
      controller.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
      events.forEach(e => window.removeEventListener(e, resetTimer));
      window.removeEventListener('security-settings-updated', handleSettingsUpdate as EventListener);
    };
  }, [logout, navigate, tenantId]);
}
