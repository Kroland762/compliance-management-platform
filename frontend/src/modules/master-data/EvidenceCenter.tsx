import { useAuthStore } from '../../store/auth';
import { useState } from 'react';
import { Button, Space, Table, Typography, message } from 'antd';
import { Link } from 'react-router-dom';
import FilePreviewModal, { downloadEvidenceFile } from '../../components/FilePreviewModal';
import { usePage } from '../workspace/Inbox';
import api from '../../api/client';

export async function download(url: string, name: string, preview = false) {
  try {
    const blob = (await api.get(url, { responseType: 'blob' })) as unknown as Blob;
    const path = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = path;
    if (preview && ['application/pdf', 'image/png', 'image/jpeg'].includes(blob.type)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else a.download = name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(path), 60000);
  } catch {
    message.error('无法读取文件，请检查权限或重试');
  }
}
export default function EvidenceCenter() {
  const can = useAuthStore(s => s.hasPermission);
  const page = usePage('/evidence');
  const [preview, setPreview] = useState<any>(null);
  return (
    <>
      <Typography.Title level={3}>证据中心</Typography.Title>
      {page.search}
      {page.warning}
      <Table
        scroll={{ x: 700 }}
        rowKey="id"
        dataSource={page.data?.items}
        loading={page.loading}
        pagination={page.pagination}
        columns={[
          { title: '文件名', dataIndex: 'originalFilename' },
          { title: '版本', dataIndex: 'version' },
          {
            title: '来源',
            render: (_, f: any) =>
              f.taskId && !can('evaluations', 'read') ? '评估单元（无查看权限）' : f.taskId ? (
                <Link to={'/assessments/' + f.taskId + '/workbench?worklist=all&filters=' + encodeURIComponent(JSON.stringify({itemId:f.questionItemId}))}>评估单元</Link>
              ) : (
                <Link to={'/remediation-actions/' + f.remediationActionId}>整改行动</Link>
              ),
          },
          { title: '上传时间', render: (_, f: any) => new Date(f.uploadedAt).toLocaleString() },
          {
            title: '操作',
            render: (_, f: any) => {
              const action = (preview: boolean) =>
                download(
                  `/remediation-actions/${f.remediationActionId}/evidence/${f.id}/download`,
                  f.originalFilename,
                  preview,
                );
              return (
                <Space>
                  {(!f.remediationActionId ||
                    ['application/pdf', 'image/png', 'image/jpeg'].includes(f.mimeType)) && (
                    <Button onClick={() => (f.remediationActionId ? action(true) : setPreview(f))}>预览</Button>
                  )}
                  <Button onClick={() => (f.remediationActionId ? action(false) : downloadEvidenceFile(f))}>
                    下载
                  </Button>
                </Space>
              );
            },
          },
        ]}
      />
      <FilePreviewModal file={preview} open={!!preview} onClose={() => setPreview(null)} />
    </>
  );
}
