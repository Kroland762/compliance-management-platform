import ReportButton from './ReportButton';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Skeleton, Space, Typography } from 'antd';
import { ArrowRightOutlined, ReloadOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import apiClient from '../../api/client';
import { RISK_DISCOVERY_SOURCE, RISK_LEVEL } from '../../constants/status';
import { useAuthStore } from '../../store/auth';
import { getApiErrorMessage } from '../../utils/error';
import { base } from './navigation';
import './dashboard.css';

interface Group { key: string; count: number; label?: string }
interface Summary {
  counts: { total: number; severe: number; unresolved: number; confirmation: number; overdue: number | null; verification: number | null };
  trend: { month: string; created: number; closed: number }[];
  sources: Group[];
  levels: Group[];
  departments: Group[];
}

const metrics = [
  ['total', '风险总数', 'risks?metric=active'],
  ['severe', '高及严重风险', 'risks?metric=severe'],
  ['unresolved', '未整改风险', 'risks?metric=unresolved'],
  ['confirmation', '待确认风险', 'risks?status=pending_confirmation'],
  ['overdue', '逾期整改', 'actions?overdue=true'],
  ['verification', '待验证整改', 'actions?status=pending_verification'],
] as const;

const colors: Record<string, string> = { critical: '#b72655', high: '#dd5543', medium: '#d78c22', low: '#239783' };
function Breakdown({ title, groups, field }: { title: string; groups: Group[]; field: string }) {
  const total = groups.reduce((n, row) => n + row.count, 0);
  return <Card title={title}>
    {!total ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无风险记录" /> :
      <div className="risk-groups">{groups.map(({ key, label, count }) =>
        <Link key={key} to={base + '/risks?' + new URLSearchParams({ metric: 'active', [field]: key })}>
          <span>{label || RISK_LEVEL[key]?.text || RISK_DISCOVERY_SOURCE[key] || key}</span>
          <b>{count}</b>
          <span className="risk-track"><i style={{ width: count / total * 100 + '%', background: colors[key] || '#407de0' }} /></span>
        </Link>)}</div>}
  </Card>;
}

export default function Dashboard() {
  const tenant = useAuthStore(s => s.selectedTenant?.id);
  const [summary, setSummary] = useState<Summary>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const retry = () => refresh(n => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setSummary(undefined);
    apiClient.get('/risks/summary', { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setSummary(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(err, '风险统计加载失败'));
    });
    return () => controller.abort();
  }, [tenant, revision]);

  const peak = Math.max(1, ...(summary?.trend.map(row => Math.max(row.created, row.closed)) ?? []));
  return <div className="risk-dash">
    <header>
      <div><Typography.Title level={3} style={{ margin: 0 }}>风险驾驶舱</Typography.Title>
        <Typography.Text type="secondary">按当前账号可见范围统计，风险指标不含已取消记录。</Typography.Text></div>
      <Space wrap><ReportButton /><Button icon={<ReloadOutlined />} onClick={retry} loading={!summary && !error}>刷新统计</Button></Space>
    </header>
    {error ? <Alert type="error" showIcon message={error} action={<Button onClick={retry}>重试</Button>} /> :
      !summary ? <Skeleton active paragraph={{ rows: 7 }} /> : <>
        <div className="risk-metrics">
          {metrics.map(([key, title, path]) => summary.counts[key] != null &&
            <Link key={key} to={base + '/' + path}>
              <span>{title}</span><ArrowRightOutlined />
              <strong className={summary.counts[key] && (key === 'severe' || key === 'overdue') ? 'attention' : ''}>{summary.counts[key]}</strong>
            </Link>)}
        </div>
        <div className="risk-grid">
          <Card title="近六个月风险趋势" extra={<span className="risk-key">新增　<span>关闭</span></span>}>
            {summary.trend.some(item => item.created || item.closed) ? <div className="risk-trend">
              {summary.trend.map(row => <div key={row.month}>
                {(['created', 'closed'] as const).map(event => <Link key={event}
                  aria-label={row.month + (event === 'created' ? ' 新增 ' : ' 关闭 ') + row[event]}
                  to={base + '/risks?month=' + row.month + '&event=' + event}>
                  {row[event]}<i style={{ height: row[event] / peak * 138 + 2 }} />
                </Link>)}
                <small>{row.month.slice(5)}月</small>
              </div>)}
            </div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="近六个月暂无风险变化" />}
          </Card>
          <Breakdown title="风险等级" groups={summary.levels} field="riskLevel" />
          <Breakdown title="责任部门" groups={summary.departments} field="ownerDepartmentId" />
          <Breakdown title="发现来源" groups={summary.sources} field="discoverySource" />
        </div>
      </>}
  </div>;
}
