import {ReviewQueue as RiskReviewQueue} from '../modules/risk-management/Reviews';
import { riskQueues } from '../modules/risk-management/navigation';
import { useAuthStore } from '../store/auth';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, message, Space, Spin, Table, Tabs, Tag, Typography } from 'antd';
import { canOpenWorkItems, queues, assetLabels, evaluationUrl, matchesWorkItem } from '../utils/workItems';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import apiClient from '../api/client';
import { getApiErrorMessage } from '../utils/error';
import { RISK_DISCOVERY_SOURCE } from '../constants/status';

const statusText: Record<string, string> = {
  pending: '待填写', in_progress: '填写中', returned: '已退回', submitted: '待复核',
  not_started: '待开始', pending_verification: '待验证',
};

import { Requests } from '../modules/assessment/Governance';
import ReviewQueue from './product-compliance/ReviewQueue';

type QueueProps = { riskOnly?: boolean; assessmentOnly?: boolean };
export default function WorkItems(props: QueueProps) {
  const can = useAuthStore(s => s.hasPermission);
  const [params, setParams] = useSearchParams();
  if (props.assessmentOnly) return <Queues {...props} />;
  const approvals = !props.riskOnly && (can('tasks','approve_publish') || can('tasks','approve_report') || can('assessment_plans','approve'));
  const reviews = !props.riskOnly && can('product_dossiers','review');
  const riskReview = can('risks','read') && can('risks','accept');
  const items = [
    ...((props.riskOnly ? riskQueues(can).length>0 : canOpenWorkItems(can)) || (!reviews && !approvals && !riskReview) ? [{ key:'tasks', label:props.riskOnly?'风险与整改':'评估与风险', children:<Queues {...props}/> }] : []),
    ...(riskReview ? [{key:'riskReviews',label:'风险审批与复评',children:<RiskReviewQueue/>}] : []),
    ...(approvals ? [{ key:'approvals', label:'待我审批', children:<Requests /> }] : []),
    ...(reviews ? [{ key:'reviews', label:'产品档案待复核', children:<ReviewQueue /> }] : []),
  ];
  if (items.length === 1) return items[0].children;
  const active = items.find(i => i.key === params.get('group')) || items[0];
  return <Tabs activeKey={active.key} items={items} destroyInactiveTabPane onChange={key => {
    const next = new URLSearchParams(params);
    next.set('group',key);next.delete('page');next.delete('q');
    setParams(next);
  }} />;
}

function Queues({ riskOnly = false, assessmentOnly = false }: { riskOnly?: boolean; assessmentOnly?: boolean }) {
  const can = useAuthStore(s => s.hasPermission);
  const enabled = canOpenWorkItems(can) || !can('product_dossiers','review');
  const available = assessmentOnly ? queues.filter(k=>k==="fill" || k==="review") : riskOnly ? riskQueues(can) : queues;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const query = riskOnly ? params.get('q') || '' : search;
  const tenant = useAuthStore(s => s.selectedTenant?.id);
  const setQuery = (value: string) => {
    if (!riskOnly) return setSearch(value);
    const next = new URLSearchParams(params);
    if (value) next.set('q', value);
    else next.delete('q');
    next.delete('page');
    setParams(next, { replace: true });
  };
  const pagination = riskOnly ? {
    current: Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1),
    pageSize: 20, showSizeChanger: false,
    onChange: (page: number) => {
      const next = new URLSearchParams(params);
      next.set('page', String(page));
      setParams(next);
    },
  } : undefined;
  const request = useRef<AbortController | null>(null);
  const [source, setData] = useState<any>({ fill: [], review: [], remediate: [], verify: [], riskConfirm: [], counts: {} });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const response: any = await apiClient.get(riskOnly ? '/work-items?module=risk' : '/work-items', { signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(response.data || { fill: [], review: [], remediate: [], verify: [], riskConfirm: [], counts: {} });
    } catch (loadError) {
      if (!controller.signal.aborted) setError(getApiErrorMessage(loadError, '待办加载失败，请稍后重试'));
    } finally { if (!controller.signal.aborted) setLoading(false); }
  };
  useEffect(() => {
    setData({});
    if (enabled || riskOnly) void load();
    return () => request.current?.abort();
  }, [riskOnly, assessmentOnly, tenant]);

  const claim = async (item: any) => {
    try {
      await apiClient.post(`/evaluations/${item.id}/review-claim`);
      message.success('已认领，可开始复核');
      await load();
    } catch (error) {
      message.error(getApiErrorMessage(error, '认领失败，该单元可能已被其他审计员认领'));
      await load();
    }
  };

  const term = query.trim().toLowerCase();
  const data = useMemo(() => Object.fromEntries(queues.map((key) =>
    [key, (source[key] || []).filter((item: any) => matchesWorkItem(item, term))])), [source, term]);
  const selected = available.find((key) => key === params.get('tab'));
  const active = selected ?? available.find((key) => data[key].length) ?? available.find((key) => source[key]?.length) ?? available[0];

  const evaluationColumns: any[] = [
    { title: '项目', render: (_: any, item: any) => item.task?.name || '-' },
    { title: '控制项', render: (_: any, item: any) => `${item.sequenceNumber} · ${item.controlPoint}` },
    { title: '资产', render: (_: any, item: any) => assetLabels(item).join('、') || '—' },
    { title: '状态', dataIndex: 'workflowStatus', width: 100, render: (value: string) => <Tag>{statusText[value] || value}</Tag> },
  ];
  const empty = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={term ? '本分类没有匹配的待办' : '暂无待办'} />;
  const hasLoadedData = available.some((key) => source[key]?.length);

  if (!riskOnly && !enabled) return can('product_dossiers','review') ? <Button onClick={()=>navigate('/product-compliance/review')}>产品档案待复核</Button> : <Empty description="暂无可访问待办"/>;
  return (
    <div>
      <Typography.Title level={3} style={{ marginBottom: 4 }}>{riskOnly ? '我的风险待办' : assessmentOnly ? '我的评估' : '我的待办'}</Typography.Title>
      <Typography.Text type="secondary">{riskOnly ? '查看分配给你的风险确认、整改和验证事项。' : assessmentOnly ? '这里与工作台的待填写、待复核共用同一批评估单元。' : '在各分类中查看需要你处理的风险确认、评估、复核、整改和验证事项。'}</Typography.Text>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 16 }}>
        <Input allowClear prefix={<SearchOutlined />} placeholder={riskOnly ? "搜索编号或标题" : "搜索项目、控制项、资产、编号或标题"}
          aria-label="搜索待办" value={query} onChange={(event) => setQuery(event.target.value)}
          style={{ maxWidth: 420, flex: '1 1 240px' }} />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新待办</Button>
      </div>
      {error && <Alert style={{ marginTop: 20 }} type="error" showIcon message="待办加载失败" description={error}
        action={<Button onClick={() => void load()}>重试</Button>} />}
      {loading && !hasLoadedData ? <div style={{ padding: 64, textAlign: 'center' }}><Spin /><div style={{ marginTop: 10 }}>正在加载待办</div></div> : !error || hasLoadedData ? (
      <Tabs activeKey={active} onChange={(tab) => {
        const next = new URLSearchParams(params);
        next.set('tab', tab);
        if (riskOnly) next.delete('page');
        setParams(next, { replace: true });
      }} items={[
        {
          key: 'riskConfirm', label: `待确认风险 ${data.riskConfirm.length}`,
          children: data.riskConfirm?.length ? <Table pagination={pagination} scroll={{ x: 760 }} rowKey="id" loading={loading} dataSource={data.riskConfirm} columns={[
            { title: '编号', dataIndex: 'code', width: 190 }, { title: '风险', dataIndex: 'title' },
            { title: '发现来源', dataIndex: 'discoverySource', width: 140, render: (value: string) => RISK_DISCOVERY_SOURCE[value] || value },
            { title: '操作', width: 100, render: (_: any, item: any) => <Button type="primary" size="small" onClick={() => navigate(`/risks/${item.id}`)}>去确认</Button> },
          ]} /> : empty,
        },
        {
          key: 'fill', label: `待填写 ${data.fill.length}`,
          children: data.fill?.length ? <Table pagination={pagination} scroll={{ x: 760 }} rowKey="id" loading={loading} dataSource={data.fill} columns={[
            ...evaluationColumns,
            { title: '操作', width: 100, render: (_: any, item: any) => <Button type="primary" size="small" onClick={() => navigate(evaluationUrl(item))}>去填写</Button> },
          ]} /> : empty,
        },
        {
          key: 'review', label: `待复核 ${data.review.length}`,
          children: data.review?.length ? <Table pagination={pagination} scroll={{ x: 760 }} rowKey="id" loading={loading} dataSource={data.review} columns={[
            ...evaluationColumns,
            { title: '认领状态', width: 110, render: (_: any, item: any) => item.reviewClaimedBy ? <Tag color="blue">我已认领</Tag> : <Tag>共享池</Tag> },
            { title: '操作', width: 180, render: (_: any, item: any) => <Space>{!item.reviewClaimedBy && <Button size="small" onClick={() => claim(item)}>认领</Button>}<Button type="primary" size="small" disabled={!item.reviewClaimedBy} onClick={() => navigate(evaluationUrl(item, true))}>去复核</Button></Space> },
          ]} /> : empty,
        },
        {
          key: 'remediate', label: `待整改 ${data.remediate.length}`,
          children: data.remediate?.length ? <Table pagination={pagination} scroll={{ x: 760 }} rowKey="id" loading={loading} dataSource={data.remediate} columns={[
            { title: '编号', dataIndex: 'code', width: 190 }, { title: '整改行动', dataIndex: 'title' },
            { title: '期限', dataIndex: 'dueDate', width: 120 },
            { title: '状态', dataIndex: 'status', width: 120, render: (value: string) => <Tag>{statusText[value] || value}</Tag> },
            { title: '操作', width: 100, render: (_: any, item: any) => <Button type="primary" size="small" onClick={() => navigate(`/remediation-actions/${item.id}`)}>去整改</Button> },
          ]} /> : empty,
        },
        {
          key: 'verify', label: `待验证 ${data.verify.length}`,
          children: data.verify?.length ? <Table pagination={pagination} scroll={{ x: 760 }} rowKey="id" loading={loading} dataSource={data.verify} columns={[
            { title: '编号', dataIndex: 'code', width: 190 }, { title: '整改行动', dataIndex: 'title' },
            { title: '提交时间', dataIndex: 'submittedAt', width: 180, render: (value: string) => value ? new Date(value).toLocaleString('zh-CN') : '-' },
            { title: '来源', render: (_: any, item: any) => [...(item.findingLinks || []).map((link: any) => link.finding?.code), ...(item.riskLinks || []).map((link: any) => link.risk?.code)].filter(Boolean).join('、') },
            { title: '操作', width: 100, render: (_: any, item: any) => <Button type="primary" size="small" onClick={() => navigate(`/remediation-actions/${item.id}`)}>去验证</Button> },
          ]} /> : empty,
        },
      ].filter(item => available.some(key => key === item.key))} />
      ) : null}
    </div>
  );
}
