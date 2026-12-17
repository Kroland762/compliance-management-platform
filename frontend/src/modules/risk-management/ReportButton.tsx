import { DownloadOutlined } from '@ant-design/icons';
import { Button, message } from 'antd';
import { useState } from 'react';
import apiClient from '../../api/client';
import { useAuthStore } from '../../store/auth';

export default function ReportButton({ filters }: { filters?: Record<string, string> }) {
  const allowed = useAuthStore(s => s.hasPermission('export', 'create') && s.hasPermission('risks', 'read') && s.hasPermission('risks', 'export'));
  const [busy, setBusy] = useState(false);
  if (!allowed) return null;

  async function download() {
    setBusy(true);
    try {
      const blob = await apiClient.get<Blob, Blob>('/export/risks', {
        params: filters ?? { report: 'management' },
        responseType: 'blob',
        timeout: 120000,
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filters ? '风险台账.xlsx' : '风险管理摘要.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      message.error('导出失败，请检查权限和筛选条件后重试');
    } finally {
      setBusy(false);
    }
  }

  return <Button icon={<DownloadOutlined />} loading={busy} onClick={download}>
    {filters ? '导出台账' : '导出管理摘要'}
  </Button>;
}
