import { useState } from 'react';
import { Button, Card, Modal, Select, Space, Table, message } from 'antd';
import { useAuthStore } from '../../store/auth';
import api from '../../api/client';
import { RISK_DISCOVERY_SOURCE } from '../../constants/status';
import { usePage } from './Inbox';
import { headers, problem } from '../assessment/Governance';

const base: Record<string, string> = {
  problem: '/account-audit/problems/',
  dossier: '/product-compliance/dossiers/',
  task: '/assessments/',
  risk: '/risks/',
};
export async function connect(origin: any, target: string, targetId: string) {
  if (!origin?.sourceId) return;
  if (!window.confirm(origin.title ? '已创建记录。确认关联来源 ' + origin.title + '？' : '确认关联所选记录？')) return;
  try {
    await api.post('/business-links', { ...origin, target, targetId }, headers());
  } catch (e) {
    problem(e);
    message.warning('已保存记录，请从来源页重试关联');
  }
}

export function Links({ type, id, title }: { type: string; id: string; title?: string }) {
  const can = useAuthStore((s) => s.hasPermission);
  const [data, set] = useState<any>();
  const [target, choose] = useState<any>();
  const source = ['problem', 'dossier'].includes(type);
  const editable = can(type === 'problem' ? 'problems' : 'product_dossiers', 'update');
  const origin = { source: type, sourceId: id };
  const load = async () => {
    try {
      set((await api.get('/business-links', { params: { type, id } })).data);
      choose(undefined);
    } catch (e) {
      problem(e);
    }
  };
  const start = (path: string) => {
    const form = new URL(path, location.origin);
    form.searchParams.set('source', type);
    form.searchParams.set('sourceId', id);
    if (location.pathname === '/account-audit/problems' && type === 'problem') {
      form.searchParams.set('problemFilters', location.search);
    }
    location.assign(form.href);
  };
  return (
    <>
      {source && can('risks','create') && can('risks','read') &&
        <Button size="small" onClick={()=>start('/risk-management/risks/new')}>登记风险</Button>}
      <Button size="small" onClick={load}>
        业务关联
      </Button>
      <Modal title={title || '业务关联'} open={!!data} onCancel={() => set(null)} footer={null}>
        {data?.related?.length ? (
          data.related.map((r: any) => (
            <p key={r.id}>
              <a href={base[r.type] + r.id}>{r.label}</a>
            </p>
          ))
        ) : (
          <p>暂无可见关联</p>
        )}
        {source && (
          <Space wrap>
            {editable && (
              <>
                <Select
                  showSearch
                  optionFilterProp="label"
                  style={{ width: 240 }}
                  placeholder="选择评估项目或风险"
                  value={target?.id}
                  options={data?.options.map((o: any) => ({
                    ...o,
                    value: o.id,
                    label: (o.type === 'task' ? '评估 · ' : '风险 · ') + o.label,
                  }))}
                  onChange={(_, o) => choose(o)}
                />
                <Button
                  disabled={!target}
                  onClick={async () => {
                    await connect(origin, target.type, target.id);
                    await load();
                  }}
                >
                  确认关联
                </Button>
              </>
            )}
            {can('tasks', 'create') && can('tasks', 'read') && (
              <Button onClick={() => start('/assessments/new')}>发起评估</Button>
            )}
            {can('risks', 'create') && can('risks', 'read') && (
              <Button onClick={() => start('/risk-management/risks/new')}>登记风险</Button>
            )}
          </Space>
        )}
      </Modal>
    </>
  );
}
export function originInfo() {
  const params = new URLSearchParams(location.search);
  const source = params.get('source'),
    sourceId = params.get('sourceId');
  if (!sourceId || !['dossier', 'problem'].includes(source || '')) return;
  return {
    source,
    sourceId,
    title: (source === 'problem' ? '账户审计问题' : '产品合规档案') + ' · ' + sourceId.slice(0, 8),
  };
}
export function Analytics() {
  const [detail, show] = useState<{ title: string; rows: any[]; path: string }>();
  const drill = (title: string, rows: any[], path: string, label = title) => (
    <Button
      type="link"
      style={{ height: 'auto', whiteSpace: 'normal' }}
      onClick={() => show({ title, rows, path })}
    >
      {label}
    </Button>
  );
  const { data: d, warning, loading } = usePage('/analytics/cross-module');
  const can = useAuthStore((s) => s.hasPermission);
  return (
    <Card title="跨模块分析" loading={loading} style={{ marginTop: 16 }}>
      {warning}
      {d?.months && (
        <>
          <Modal open={!!detail} title={detail?.title} footer={null} onCancel={() => show(undefined)}>
            <Table
              key={detail?.title}
              size="small"
              dataSource={detail?.rows}
              scroll={{ x: 440 }}
              rowKey={(r) => r.source + r.id}
              columns={[
                { title: '来源 / 到期日', dataIndex: 'source' },
                { title: '关联记录', render: (_, r) => <a href={(detail?.path || '') + r.id}>{r.title}</a> },
              ]}
            />
          </Modal>
          <Space wrap>
            {can('product_dossiers', 'read') &&
              drill(
                `已关联评估的产品档案 ${d.assessed} / ${d.dossiers}`,
                d.details?.assessed || [],
                '/assessments/'
              )}
            {can('problems', 'read') &&
              drill(`已关联风险的账户问题 ${d.linked} / ${d.problems}`, d.details?.linked || [], '/risks/')}
            {can('assets', 'read') &&
              drill(`评估覆盖资产 ${d.covered} / ${d.assets}`, d.details?.covered || [], '/assessments/')}
            {d.findings != null && <a href="/findings">评估发现 {d.findings}</a>}
          </Space>
          {can('risks', 'read') && (
            <>
              <p>
                风险来源　
                {d.sources.map((s: any) => (
                  <a key={s.key} href={'/risk-management/risks?discoverySource=' + s.key}>
                    {RISK_DISCOVERY_SOURCE[s.key]} {s.count}　
                  </a>
                ))}
              </p>
              <p>
                责任部门　
                {d.departments.map((s: any) => (
                  <a key={s.id} href={'/risk-management/risks?ownerDepartmentId=' + s.id}>
                    {s.name} {s.count}　
                  </a>
                ))}
              </p>
            </>
          )}
          {can('remediation_actions', 'read') && (
            <Table
              size="small"
              scroll={{ x: 460 }}
              rowKey="month"
              dataSource={d.months}
              pagination={false}
              columns={[
                { title: '到期月份', dataIndex: 'month' },
                {
                  title: '整改行动',
                  dataIndex: 'total',
                  render: (n, r: any) =>
                    drill(r.month + ' · 整改行动', r.rows, '/remediation-actions/', String(n)),
                },
                {
                  title: '已完成',
                  dataIndex: 'completed',
                  render: (n, r: any) =>
                    drill(
                      r.month + ' · 已完成',
                      r.rows.filter((a: any) => a.completed),
                      '/remediation-actions/',
                      String(n)
                    ),
                },
                {
                  title: '仍逾期',
                  dataIndex: 'overdue',
                  render: (n, r: any) =>
                    drill(
                      r.month + ' · 仍逾期',
                      r.rows.filter((a: any) => a.overdue),
                      '/remediation-actions/',
                      String(n)
                    ),
                },
              ]}
            />
          )}
          {d.recent.length > 0 && (
            <p>
              近期动态　
              {d.recent.map((n: any) => (
                <a key={n.id} href="/workspace/notifications">
                  {n.title}　
                </a>
              ))}
            </p>
          )}
        </>
      )}
    </Card>
  );
}
