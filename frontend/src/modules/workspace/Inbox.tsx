import { useEffect, useState } from 'react';
import { Alert, Button, Input, Space, Table, Tag, Typography, message } from 'antd';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../api/client';
import { useAuthStore } from '../../store/auth';
import { getApiErrorMessage } from '../../utils/error';

export function usePage(url: string, params: Record<string, unknown> = {}) {
  const tenant = useAuthStore((s) => s.selectedTenant?.id);
  const [query, setQuery] = useSearchParams();
  const [data, setData] = useState<any>();
  const [error, setError] = useState('');
  const [tick, refresh] = useState(0);
  const page = Math.max(1, Number(query.get('page')) || 1);
  const options = JSON.stringify({ page, pageSize: 20, keyword: query.get('q') || undefined, ...params });
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError('');
    api
      .get(url, { params: JSON.parse(options) })
      .then(({ data }) => {
        if (active) setData(data);
      })
      .catch((e) => {
        if (active) setError(getApiErrorMessage(e, '读取失败'));
      });
    return () => {
      active = false;
    };
  }, [url, tenant, options, tick]);
  const update = (values: Record<string, string>) =>
    setQuery(new URLSearchParams({ ...Object.fromEntries(query), ...values }));
  const reload = () => refresh((n) => n + 1);
  return {
    data,
    reload,
    loading: !data && !error,
    warning: error && <Alert type="error" message={error} action={<Button onClick={reload}>重试</Button>} />,
    search: (
      <Input.Search
        key={query.get('q')}
        allowClear
        style={{ maxWidth: 340, marginBottom: 16 }}
        placeholder="搜索"
        defaultValue={query.get('q') || ''}
        onSearch={(q) => update({ q, page: '1' })}
      />
    ),
    pagination: {
      current: page,
      pageSize: 20,
      total: data?.pagination?.total || 0,
      showSizeChanger: false,
      onChange: (p: number) => update({ page: String(p) }),
    },
  };
}

export default function Inbox() {
  const can = useAuthStore((s) => s.hasPermission);
  const page = usePage('/notifications');
  return (
    <>
      <Typography.Title level={3}>消息通知</Typography.Title>
      {page.search}
      {page.warning}
      <Table
        rowKey="id"
        scroll={{ x: 700 }}
        loading={page.loading}
        dataSource={page.data?.items}
        pagination={page.pagination}
        columns={[
          {
            title: '通知',
            render: (_, n: any) => (
              <>
                <Tag color={n.isRead ? 'default' : 'blue'}>{n.isRead ? '已读' : '未读'}</Tag>
                {n.title}
                <p>{n.content}</p>
              </>
            ),
          },
          { title: '时间', render: (_, n: any) => new Date(n.createdAt).toLocaleString() },
          {
            title: '操作',
            render: (_, n: any) => (
              <Space>
                {n.notificationType==='risk_review_due' && can('risks','read') && can('risks','accept') ? (
                  <Link to="/risk-management/work-items?group=riskReviews">风险审批与复评</Link>
                ) : n.notificationType.startsWith('approval_') ? (
                  <Link
                    to={
                      n.notificationType === 'approval_pending'
                        ? '/workspace/approvals'
                        : '/workspace/applications'
                    }
                  >
                    查看申请
                  </Link>
                ) : n.taskId && can('tasks', 'read') ? (
                  <Link to={'/assessments/' + n.taskId}>查看项目</Link>
                ) : (
                  <Link to="/work-items">查看待办</Link>
                )}
                {!n.isRead && can('notifications', 'update') && (
                  <Button
                    onClick={async () => {
                      try {
                        await api.put('/notifications/' + n.id + '/read');
                        page.reload();
                      } catch (e) {
                        message.error(getApiErrorMessage(e, '操作失败'));
                      }
                    }}
                  >
                    标为已读
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
    </>
  );
}
