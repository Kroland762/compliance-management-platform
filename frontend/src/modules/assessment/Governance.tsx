import { useState, useEffect, createContext, useContext } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { Link } from 'react-router-dom';
import { usePage } from '../workspace/Inbox';
import { download } from '../master-data/EvidenceCenter';
import { useAuthStore } from '../../store/auth';
import api from '../../api/client';
import { getApiErrorMessage } from '../../utils/error';

const labels: Record<string, string> = {
  plan: '计划审批',
  publish: '发布审批',
  report: '报告审批',
  pending: '待审批',
  approved: '已批准',
  rejected: '已退回',
  withdrawn: '已撤回',
  expired: '已失效',
};
const Policy = createContext<string | undefined>(undefined);
export function PolicyProvider({ children }: { children: React.ReactNode }) {
  const [date, setDate] = useState<string>();
  useEffect(() => {
    let active = true;
    api
      .get('/approvals/config')
      .then(({ data }) => {
        if (active) setDate(data?.activated);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return <Policy.Provider value={date}>{children}</Policy.Provider>;
}
export function useGoverned(created?: string) {
  const date = useContext(Policy);
  return !!date && (!created || new Date(created) >= new Date(date));
}
export const headers = (version = 0) => ({
  headers: { 'Idempotency-Key': crypto.randomUUID(), 'If-Match': String(version) },
});
export const problem = (e: unknown) => message.error(getApiErrorMessage(e, '操作失败，请刷新后重试'));

export function Apply({
  id,
  kind,
  done,
  correction = false,
}: {
  id: string;
  kind: string;
  done?: () => void;
  correction?: boolean;
}) {
  const [note, write] = useState('');
  const [value, select] = useState<string>();
  const [config, set] = useState<any>();
  const [busy, loading] = useState(false);
  async function start() {
    try {
      write('');
      select(undefined);
      set((await api.get('/approvals/candidates', { params: { id, kind } })).data);
    } catch (e) {
      problem(e);
    }
  }
  async function submit() {
    loading(true);
    try {
      await api.post('/approvals', { id, kind, reviewer: value, correction: note }, headers(config.version));
      message.success('已提交审批');
      set(null);
      done?.();
    } catch (e) {
      problem(e);
    } finally {
      loading(false);
    }
  }
  return (
    <>
      <Button type="primary" onClick={start}>
        提交{labels[kind]}
      </Button>
      <Modal
        open={!!config}
        title={labels[kind]}
        onCancel={() => set(null)}
        onOk={submit}
        confirmLoading={busy}
        okText="提交申请"
        cancelText="取消"
        okButtonProps={{ disabled: !value }}
      >
        {!config?.options?.length ? (
          <Alert type="warning" message="没有符合权限范围的独立审批人，请联系管理员配置角色。" />
        ) : (
          <Select
            style={{ width: '100%' }}
            placeholder="选择独立审批人"
            value={value}
            onChange={select}
            options={config.options.map((o: any) => ({ label: o.name, value: o.id }))}
          />
        )}
        {correction && (
          <Input.TextArea
            maxLength={3000}
            placeholder="更正说明（必填）"
            value={note}
            onChange={(e) => write(e.target.value)}
          />
        )}
        <p>申请将保存当前内容。变更后需要重新提交。</p>
      </Modal>
    </>
  );
}

function Details({ data }: { data: any }) {
  return (
    <>
      {Object.entries(data || {}).map(([name, rows]) => (
        <details key={name} style={{ marginBlock: 12 }}>
          <summary>
            {name} · {(rows as any[]).length}
          </summary>
          {(rows as any[]).map((row, i) => (
            <Descriptions
              key={i}
              size="small"
              column={1}
              bordered
              items={Object.entries(row).map(([key, value]) => ({
                key,
                label: key,
                children: (
                  <span style={{ overflowWrap: 'anywhere' }}>
                    {typeof value === 'object' ? JSON.stringify(value) : String(value)}
                  </span>
                ),
              }))}
            />
          ))}
        </details>
      ))}
    </>
  );
}

export function Requests({ mine = false }: { mine?: boolean }) {
  const p = usePage('/approvals', { mine });
  const [request, set] = useState<any>();
  const [reason, write] = useState('');
  const [busy, loading] = useState(false);
  async function open(r: any) {
    try {
      write('');
      set({ ...r, data: (await api.get('/approvals/' + r.id)).data });
    } catch (e) {
      problem(e);
    }
  }
  async function act(r: any, decision: string) {
    loading(true);
    try {
      const { data } = await api.post(
        '/approvals/' + r.id + (mine ? '/withdraw' : '/decision'),
        { decision, reason },
        headers(r.version),
      );
      message.info(labels[data.state]);
      set(null);
      p.reload();
    } catch (e) {
      problem(e);
    } finally {
      loading(false);
    }
  }
  return (
    <>
      <Typography.Title level={3}>{mine ? '我的申请' : '待我审批'}</Typography.Title>
      {p.warning}
      <Table
        rowKey="id"
        scroll={{ x: 800 }}
        pagination={p.pagination}
        dataSource={p.data?.items}
        loading={p.loading}
        columns={[
          { title: '申请', dataIndex: 'title' },
          { title: '类型', render: (_, r: any) => labels[r.kind] },
          { title: '提交时间', render: (_, r: any) => new Date(r.created).toLocaleString() },
          { title: '状态', render: (_, r: any) => <Tag>{labels[r.state]}</Tag> },
          { title: '意见', dataIndex: 'reason' },
          {
            title: '操作',
            render: (_, r: any) => (
              <Space>
                <Button onClick={() => open(r)}>查看申请</Button>
                {mine && r.state === 'pending' && (
                  <Button loading={busy} onClick={() => act(r, 'withdrawn')}>
                    撤回
                  </Button>
                )}
                {mine && r.state !== 'pending' && (
                  <Link to={r.plan_id ? '/assessment-plans' : '/assessments/' + r.task_id}>返回处理</Link>
                )}
              </Space>
            ),
          },
        ]}
      />
      <Modal open={!!request} title={request?.title} width={800} onCancel={() => set(null)} footer={null}>
        <Details data={request?.data} />
        {!mine && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Input.TextArea
              placeholder="审批意见，退回时必填"
              maxLength={2000}
              value={reason}
              onChange={(e) => write(e.target.value)}
            />
            <Space>
              <Button disabled={!reason.trim()} loading={busy} onClick={() => act(request, 'rejected')}>
                退回
              </Button>
              <Button type="primary" loading={busy} onClick={() => act(request, 'approved')}>
                批准{labels[request?.kind]}
              </Button>
            </Space>
          </Space>
        )}
      </Modal>
    </>
  );
}

export function Config() {
  const p = usePage('/approvals/config');
  const counts = p.data?.counts || {};
  const ready = ['plan', 'publish', 'report'].every((k) => counts[k] > 0);
  return (
    <Card title="审批配置" loading={p.loading}>
      {p.warning}
      <Alert
        type={ready ? 'info' : 'warning'}
        message={
          p.data?.activated
            ? '独立审批已启用'
            : '启用后，新建项目及新建或修订的计划需要独立审批。原有项目沿用原流程。'
        }
      />
      <p>
        在角色管理中为独立成员授予对应审批权限及读取范围。报告申请人、审批人还需具备导出及报告中所有记录的读取权限。
      </p>
      {Object.entries(counts).map(([k, v]) => (
        <p key={k}>
          {labels[k]} · 候选审批人 {String(v)}
        </p>
      ))}
      <Space>
        <Button onClick={p.reload}>重新检查</Button>
        {!p.data?.activated && (
          <Button
            type="primary"
            disabled={!ready}
            onClick={() =>
              Modal.confirm({
                title: '为本租户启用独立审批？',
                content: '启用后不能直接关闭。请确认各部门都有符合数据范围的独立审批人。',
                onOk: async () => {
                  try {
                    await api.post('/approvals/activate', {}, headers());
                    window.location.reload();
                  } catch (e) {
                    problem(e);
                  }
                },
              })
            }
          >
            启用审批
          </Button>
        )}
      </Space>
    </Card>
  );
}

export function Reports() {
  const p = usePage('/assessment-reports');
  const can = useAuthStore((s) => s.hasPermission);
  const [versions, set] = useState<any[]>();
  async function open(id: string) {
    try {
      set((await api.get('/assessment-reports/' + id + '/versions')).data);
    } catch (e) {
      problem(e);
    }
  }
  return (
    <>
      <Typography.Title level={3}>评估报告</Typography.Title>
      {p.search}
      {p.warning}
      <Table
        rowKey="id"
        dataSource={p.data?.items}
        loading={p.loading}
        pagination={p.pagination}
        columns={[
          { title: '评估项目', render: (_, r: any) => <Link to={'/assessments/' + r.id}>{r.title}</Link> },
          { title: '版本数', dataIndex: 'versions' },
          { title: '最近发布', render: (_, r: any) => new Date(r.published).toLocaleString() },
          { title: '操作', render: (_, r: any) => <Button onClick={() => open(r.id)}>发布历史</Button> },
        ]}
      />
      <Modal title="发布历史" open={!!versions} footer={null} onCancel={() => set(undefined)}>
        {versions?.map((v) => (
          <Card key={v.id} title={'V' + v.version + ' · ' + new Date(v.published).toLocaleString()}>
            <p>审批人 {v.reviewer}</p>
            {['pdf', 'xlsx'].map((f) => (
              <div key={f} style={{ overflowWrap: 'anywhere' }}>
                {can('export', 'create') && (
                  <Button
                    onClick={() =>
                      download(
                        '/assessment-reports/' + v.id + '/download/' + f,
                        '评估报告-V' + v.version + '.' + f,
                      )
                    }
                  >
                    {f.toUpperCase()}
                  </Button>
                )}
                <p>SHA-256　{v.files[f]}</p>
              </div>
            ))}
          </Card>
        ))}
      </Modal>
    </>
  );
}

export function PlanHistory({ id }: { id: string }) {
  const [data, set] = useState<any>();
  return (
    <>
      <Button
        size="small"
        onClick={async () => {
          try {
            set((await api.get('/assessment-plans/' + id + '/revisions')).data);
          } catch (e) {
            problem(e);
          }
        }}
      >
        历史
      </Button>
      <Modal open={!!data} onCancel={() => set(null)} footer={null} title="计划版本与执行记录">
        {data && <Details data={{ 审批版本: data.revisions, 近期执行: data.plan.executions || [] }} />}
      </Modal>
    </>
  );
}
