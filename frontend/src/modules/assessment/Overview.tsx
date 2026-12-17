import { useState } from 'react';
import { Card, Progress, Select, Space, Table, Typography, Button } from 'antd';
import { Link } from 'react-router-dom';
import { usePage } from '../workspace/Inbox';
import { TASK_STATUS } from '../../constants/status';

export default function Overview() {
  const { data, loading, warning } = usePage('/assessments/summary');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const rows = (data?.projects || []).map((p: any) => {
    const units = data.units.filter((u: any) => u.taskId === p.id);
    const findings = data.findings.filter((f: any) => f.taskId === p.id);
    const open = findings.filter((f: any) => !['resolved', 'cancelled'].includes(f.status)).length;
    const reviewed = units.filter((u: any) => u.workflowStatus === 'reviewed');
    const count = (status: string) => reviewed.filter((u: any) => u.complianceStatus === status).length;
    return {
      ...p,
      standard: p.template?.name,
      period: p.createdAt.slice(0, 7),
      reviewed: reviewed.length,
      total: units.length,
      department: data.departments[p.departmentId] || '未分配',
      open,
      closed: findings.length - open,
      overdue:
        p.periodEnd &&
        new Date(p.periodEnd) < new Date() &&
        units.some((u: any) => ['pending', 'returned', 'in_progress'].includes(u.workflowStatus)),
      pending: units.filter((u: any) => u.workflowStatus === 'submitted').length,
      units,
      results: [count('compliant'), count('partial'), count('non_compliant'), count('not_applicable')].join(' / '),
    };
  });
  const filtered = rows.filter((r: any) => Object.entries(filters).every(([k, v]) => !v || r[k] === v));
  const [metric, setMetric] = useState('');
  const visible = filtered.filter(
    (r: any) =>
      !metric ||
      (metric === 'active'
        ? !['closed', 'cancelled'].includes(r.status)
        : metric === 'closedProject'
          ? r.status === 'closed'
          : !!r[metric]),
  );
  const domains = new Map<string, { total: number; passed: number }>();
  for (const row of visible)
    for (const u of row.units) {
      const d = domains.get(u.controlDomain) || { total: 0, passed: 0 };
      d.total++;
      if (u.complianceStatus === 'compliant' && u.workflowStatus === 'reviewed') d.passed++;
      domains.set(u.controlDomain, d);
    }
  return (
    <>
      <Typography.Title level={3}>评估概览</Typography.Title>
      {warning}
      <Space wrap>
        {Object.entries({ department: '责任部门', standard: '合规标准', period: '创建月份' }).map(([k, label]) => (
          <Select
            key={k}
            placeholder={label}
            allowClear
            style={{ minWidth: 180 }}
            onChange={(v) => setFilters({ ...filters, [k]: v })}
            options={Array.from(new Set<string>(rows.map((r: any) => r[k]))).map((value) => ({
              value,
              label: value,
            }))}
          />
        ))}
      </Space>
      <Card style={{ marginBlock: 16 }} loading={loading}>
        <Space wrap>
          {Object.entries({
            '': '全部项目',
            active: '进行中',
            closedProject: '已关闭',
            overdue: '逾期未提交',
            pending: '待复核',
            open: '未闭环发现',
            approval: '待审批',
          }).map(([k, label]) => (
            <Button key={k} type={metric === k ? 'primary' : 'default'} onClick={() => setMetric(k)}>
              {label}{' '}
              {
                filtered.filter(
                  (r: any) =>
                    !k ||
                    (k === 'active'
                      ? !['closed', 'cancelled'].includes(r.status)
                      : k === 'closedProject'
                        ? r.status === 'closed'
                        : !!r[k]),
                ).length
              }
            </Button>
          ))}
        </Space>
      </Card>
      <Table
        rowKey="id"
        scroll={{ x: 960 }}
        dataSource={visible}
        columns={[
          { title: '项目', render: (_, r: any) => <Link to={'/assessments/' + r.id}>{r.name}</Link> },
          { title: '部门', dataIndex: 'department' },
          { title: '标准', dataIndex: 'standard' },
          { title: '状态', render: (_, r: any) => TASK_STATUS[r.status]?.text || r.status },
          {
            title: '复核进度',
            width: 150,
            render: (_, r: any) =>
              r.total ? <Progress percent={Math.round((100 * r.reviewed) / r.total)} /> : '—',
          },
          { title: '符合 / 部分 / 不符合 / 不适用', dataIndex: 'results' },
          { title: '待复核', dataIndex: 'pending' },
          {
            title: '已闭环 / 待处理',
            render: (_, r: any) => (
              <Link to={'/assessments/' + r.id + '?tab=findings'}>
                {r.closed} / {r.open}
              </Link>
            ),
          },
        ]}
      />
      <Card title="控制域分布 · 已复核符合数 / 评估单元数">
        {[...domains].map(([key, d]) => (
          <p key={key}>
            {key}　{d.passed} / {d.total}
            <Progress percent={Math.round((100 * d.passed) / d.total)} />
          </p>
        ))}
      </Card>
    </>
  );
}
