import ReportButton from './ReportButton';
import { ModelButton } from './Scoring';
import dayjs from 'dayjs';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, DatePicker, Input, Select, Space, Table, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import apiClient from '../../api/client';
import { RISK_CREATION_MODE, RISK_DISCOVERY_SOURCE, RISK_LEVEL, RISK_STATUS, TREATMENT_STRATEGY } from '../../constants/status';
import { useAuthStore } from '../../store/auth';
import { getApiErrorMessage } from '../../utils/error';
import { DepartmentSelect } from '../../components/lookups';

const actionStatus: Record<string, string> = { draft: '草稿', not_started: '待开始', in_progress: '整改中', pending_verification: '待验证', completed: '已完成', cancelled: '已取消' };


const metrics: Record<string, string> = { active: '未取消风险', severe: '高及严重风险', unresolved: '未整改风险' };
function positive(value: string | null, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= max ? n : undefined;
}

export default function Register({ actions = false }: { actions?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const get = (key: string) => params.get(key) || undefined;
  const can = useAuthStore(s => s.hasPermission);
  const tenant = useAuthStore(s => s.selectedTenant?.id);
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const page = positive(params.get('page')) ?? 1;
  const pageSize = positive(params.get('pageSize'), 100) ?? 20;
  const title = actions ? '整改行动' : '风险台账';
  const keys = actions ? ['status', 'overdue', 'ownerDepartmentId', 'ownerUserId'] :
      ['status', 'overdue', 'ownerDepartmentId', 'riskLevel', 'discoverySource', 'creationMode', 'treatmentStrategy',
        'source','sourceId','metric', 'month', 'event', 'taskId', 'dateFrom', 'dateTo', 'mine', 'keyword'];
  const query = Object.fromEntries([...params].filter(([key]) => keys.includes(key)));
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    setRows([]);
    setTotal(0);
    apiClient.get(actions ? '/remediation-actions' : '/risks', { params: { ...query, page, pageSize } })
      .then(({ data }: any) => {
        if (!current) return;
        setRows(data.items);
        setTotal(data.pagination.total);
      }).catch(err => { if (current) setError(getApiErrorMessage(err, title + '加载失败')); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [actions, tenant, params, page, pageSize, revision, title]);

  const applyFilters = (patch: Record<string, unknown>) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === '') next.delete(key);
      else next.set(key, String(value));
    }
    setParams(next);
  };
  const reload = () => refresh(n => n + 1);
  return <div className="risk-register">
    <Space wrap style={{ width: '100%', justifyContent: 'space-between', marginBottom: 16 }}>
      <Typography.Title level={3} style={{ margin: 0 }}>{location.state?.legacy && !actions ? '风险与整改' : title}</Typography.Title>
      {!actions && <ReportButton filters={query} />}
      {!actions && can('risks', 'create') && <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/risk-management/risks/new')}>新增风险</Button>}
    </Space>
    {!actions && get('sourceId') && <Tag closable onClose={()=>applyFilters({source:undefined,sourceId:undefined})}>关联来源 · {get('source')==='finding'?'评估不符合项':get('source')==='problem'?'账户问题':'产品档案'} · {get('sourceId')?.slice(0,8)}</Tag>}
    <Space wrap style={{ marginBottom: 16 }}>
      {actions ? <Select allowClear placeholder="状态" style={{ width: 140 }} value={get('status')}
        options={Object.entries(actionStatus).map(([value, label]) => ({ value, label }))} onChange={status => applyFilters({ status })} /> : <>
      <Input.Search key={get("keyword")} defaultValue={get("keyword")} allowClear placeholder="风险编号或标题" style={{ width: 260 }} onSearch={(keyword) => applyFilters({ keyword })} />
      <Select allowClear placeholder="发现来源" style={{ width: 160 }} value={get("discoverySource")} onChange={(discoverySource) => applyFilters({ discoverySource })} options={Object.entries(RISK_DISCOVERY_SOURCE).map(([value, label]) => ({ value, label }))} />
      <Select allowClear placeholder="创建方式" style={{ width: 150 }} value={get("creationMode")} onChange={(creationMode) => applyFilters({ creationMode })} options={Object.entries(RISK_CREATION_MODE).map(([value, label]) => ({ value, label }))} />
      <Select allowClear placeholder="状态" style={{ width: 140 }} value={get("status")} onChange={(status) => applyFilters({ status })} options={Object.entries(RISK_STATUS).map(([value, item]) => ({ value, label: item.text }))} />
      <Select allowClear placeholder="等级" style={{ width: 120 }} value={get("riskLevel")} onChange={(riskLevel) => applyFilters({ riskLevel })} options={Object.entries(RISK_LEVEL).map(([value, item]) => ({ value, label: item.text }))} />
      <Select allowClear placeholder="策略" style={{ width: 120 }} value={get("treatmentStrategy")} onChange={(treatmentStrategy) => applyFilters({ treatmentStrategy })} options={Object.entries(TREATMENT_STRATEGY).map(([value, label]) => ({ value, label }))} />
      <DepartmentSelect allowClear purpose="risk-filter" placeholder="责任部门" style={{ width: 180 }} value={get("ownerDepartmentId")} onChange={(ownerDepartmentId) => applyFilters({ ownerDepartmentId })} />
      <DatePicker.RangePicker value={get('dateFrom') && get('dateTo') ? [dayjs(get('dateFrom')), dayjs(get('dateTo'))] : null} onChange={(dates) => applyFilters({ dateFrom: dates?.[0]?.format('YYYY-MM-DD'), dateTo: dates?.[1]?.format('YYYY-MM-DD') })} />
      <Checkbox checked={get('mine') === 'true'} onChange={(event) => applyFilters({ mine: event.target.checked || undefined })}>与我相关</Checkbox>
      {get('metric') && <Tag closable onClose={() => applyFilters({ metric: undefined })}>{metrics[get('metric')!]}</Tag>}
      {get('month') && <Tag closable onClose={() => applyFilters({ month: undefined, event: undefined })}>{get('month')} {get('event') === 'closed' ? '关闭' : '新增'}</Tag>}
      </>}
      <Checkbox checked={get('overdue') === 'true'} onChange={e => applyFilters({ overdue: e.target.checked || undefined })}>已逾期</Checkbox>
      <Button onClick={() => setParams({})}>清除筛选</Button>
      {!actions && <ModelButton />}
      <Button icon={<ReloadOutlined />} onClick={reload}>刷新</Button>
    </Space>
    {error ? <Alert type="error" showIcon message={error} action={<Button onClick={reload}>重试</Button>} /> :
      <Table rowKey="id" loading={loading} dataSource={rows} scroll={{ x: actions ? 760 : 1300 }}
        locale={{ emptyText: actions ? '暂无整改行动' : '暂无风险记录' }}
        pagination={{ current: page, pageSize, total, showSizeChanger: true, showTotal: n => `共 ${n} 条`,
          onChange: (p, size) => applyFilters({ page: size === pageSize ? p : 1, pageSize: size }) }}
        columns={actions ? [
        { title: '编号', dataIndex: 'code', width: 190, render: (value: string, item: any) => <Link to={`/remediation-actions/${item.id}`}>{value}</Link> }, { title: '整改行动', dataIndex: 'title' },
        { title: '风险', width: 80, render: (_: any, item: any) => item.riskLinks?.length || 0 }, { title: '状态', dataIndex: 'status', width: 130, render: (value: string) => <Tag>{actionStatus[value] || value}</Tag> }, { title: '期限', dataIndex: 'dueDate', width: 120 },
        ] : [
      { title: '编号', dataIndex: 'code', width: 190, render: (value: string, item: any) => <Link to={`/risks/${item.id}`}>{value}</Link> },
      { title: '风险', dataIndex: 'title' },
      { title: '发现来源', dataIndex: 'discoverySource', width: 130, render: (value: string) => RISK_DISCOVERY_SOURCE[value] || value },
      { title: '等级', dataIndex: 'riskLevel', width: 90, render: (value: string) => <Tag color={RISK_LEVEL[value]?.color}>{RISK_LEVEL[value]?.text || value}</Tag> },
      { title: '当前剩余风险', width: 140, render: (_, item) => {
        const score = item.latestAssessment?.scores.residual;
        return <Link to={`/risks/${item.id}`}>{score ? <Tag color={RISK_LEVEL[score.level].color}>{score.score} 分 · {RISK_LEVEL[score.level].text}</Tag> : '待评估'}</Link>;
      } },
      { title: '责任部门', width: 150, render: (_: any, item: any) => item.ownerDepartment?.name || '—' },
      { title: '负责人', width: 120, render: (_: any, item: any) => item.owner?.displayName || '—' },
      { title: '状态', dataIndex: 'status', width: 120, render: (value: string,item:any) => item.acceptanceExpired ? <Tag color="red">接受已到期</Tag> : <Tag color={RISK_STATUS[value]?.color}>{RISK_STATUS[value]?.text || value}</Tag> },
      { title: '期限', dataIndex: 'dueDate', width: 120, render: (value: string) => value || '—' },
        ]} />}
  </div>;
}
