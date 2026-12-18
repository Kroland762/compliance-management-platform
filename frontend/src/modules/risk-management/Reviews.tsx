import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  List,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  message,
} from 'antd';
import { Link } from 'react-router-dom';
import api from '../../api/client';
import { getApiErrorMessage } from '../../utils/error';
import { usePage } from '../workspace/Inbox';

const labels: Record<string, string> = {
  apply: '提交审批',
  approved: '批准接受',
  rejected: '退回申请',
  withdrawn: '撤回申请',
  reopened: '转回处置',
};
const states: Record<string, string> = {
  approved: '已批准',
  pending: '待审批',
  rejected: '已退回',
  withdrawn: '已撤回',
  expired: '已失效',
  reopened: '已转回处置',
};
type Entry = {
  id: string;
  state: string;
  mine: boolean;
  assigned: boolean;
  reason: string;
  comment: string;
  applicant_name: string;
  reviewer_name: string;
  created: string;
  due: string;
};
type ReviewData = { items: Entry[]; today: string; candidates: { id: string; name: string }[] };
export function RiskReviews({ risk, reload }: { risk: any; reload: () => void }) {
  const [tick, retry] = useState(0);
  const [data, set] = useState<ReviewData>();
  const [error, warn] = useState('');
  const [mode, open] = useState('');
  const [busy, save] = useState(false);
  const [form] = Form.useForm();
  const pending = data?.items?.find((r) => r.state === 'pending');
  const accepted = risk.status === 'accepted';
  const canApply = ['open', 'remediating', 'accepted'].includes(risk.status);
  useEffect(() => {
    let alive = true;
    api
      .get('/risks/' + risk.id + '/reviews')
      .then(({ data }) => {
        if (alive) set(data);
      })
      .catch((e) => {
        if (alive) warn(getApiErrorMessage(e, '审批记录加载失败'));
      });
    return () => {
      alive = false;
    };
  }, [risk.id, tick]);
  const start = (action: string) => {
    form.resetFields();
    open(action);
  };
  async function submit(values: any) {
    save(true);
    try {
      await api.post(
        '/risks/' + risk.id + '/accept',
        {
          ...values,
          reviewDueDate: values.reviewDueDate?.format('YYYY-MM-DD'),
          action: mode,
          requestId: pending?.id,
        },
        { headers: { 'If-Match': String(risk.lockVersion), 'Idempotency-Key': crypto.randomUUID() } }
      );
      message.success(mode === 'apply' ? '已提交独立审批' : '操作成功');
      open('');
      reload();
    } catch (e) {
      message.error(getApiErrorMessage(e, '操作失败，请刷新后重试'));
    } finally {
      save(false);
    }
  }
  return (
    <Card title="风险接受与复评" style={{ marginBottom: 16 }}>
      {error && (
        <Alert
          type="error"
          message={error}
          action={
            <Button
              onClick={() => {
                warn('');
                retry((n) => n + 1);
              }}
            >
              重试
            </Button>
          }
        />
      )}
      {accepted && (
        <Alert
          style={{ marginBottom: 12 }}
          type={data && risk.reviewDueDate <= data.today ? 'warning' : 'info'}
          message={
            '复查日期 ' +
            risk.reviewDueDate +
            (data && risk.reviewDueDate < data.today ? ' · 接受已到期，请复评' : '')
          }
          description={risk.acceptanceReason}
        />
      )}
      <Space wrap>
        {!pending && canApply && (
          <Button disabled={!data} onClick={() => start('apply')}>
            {accepted ? '复评并申请续期' : '接受风险'}
          </Button>
        )}
        {!pending && accepted && <Button onClick={() => start('reopened')}>转回处置</Button>}
        {pending?.assigned && (
          <>
            <Button type="primary" onClick={() => start('approved')}>
              批准接受
            </Button>
            <Button danger onClick={() => start('rejected')}>
              退回申请
            </Button>
          </>
        )}
        {pending?.mine && <Button onClick={() => start('withdrawn')}>撤回申请</Button>}
      </Space>
      {!!data?.items?.length && (
        <List
          dataSource={data.items}
          pagination={{ pageSize: 5 }}
          renderItem={(r) => (
            <List.Item>
              <div style={{ overflowWrap: 'anywhere' }}>
                <Tag color={r.state === 'pending' ? 'gold' : 'default'}>{states[r.state]}</Tag>
                {r.applicant_name} {r.reviewer_name && ' → ' + r.reviewer_name} ·{' '}
                {new Date(r.created).toLocaleString()} {r.due && ' · 复查 ' + r.due}
                <div>依据　{r.reason}</div>
                {r.comment && <div>意见　{r.comment}</div>}
              </div>
            </List.Item>
          )}
        />
      )}
      <Modal
        title={labels[mode]}
        open={!!mode}
        onCancel={() => open('')}
        okText="确认操作"
        confirmLoading={busy}
        onOk={() => form.submit()}
      >
        {pending && (
          <p>
            {pending.reason} · 复查日期 {pending.due}
          </p>
        )}
        {mode === 'reopened' && <p>风险将恢复为未处置状态，保留原审批历史。</p>}
        <Form layout="vertical" form={form} onFinish={submit}>
          {mode === 'apply' && (
            <>
              {!data?.candidates?.length && (
                <Alert
                  type="warning"
                  message="暂无具备风险接受权限及数据范围的独立审批人。请联系管理员，审批人不能是申请人或风险负责人。"
                />
              )}
              <Form.Item name="reviewer" label="独立审批人" rules={[{ required: true }]}>
                <Select options={data?.candidates?.map((c) => ({ value: c.id, label: c.name }))} />
              </Form.Item>
              <Form.Item name="reviewDueDate" label="下次复查日期" rules={[{ required: true }]}>
                <DatePicker disabledDate={(d) => d.format('YYYY-MM-DD') <= String(data?.today)} />
              </Form.Item>
            </>
          )}
          <Form.Item
            name="reason"
            label={mode === 'apply' ? '风险判断、控制措施与接受依据' : '处理意见'}
            rules={[{ required: !['approved', 'withdrawn'].includes(mode), whitespace: true }]}
          >
            <Input.TextArea rows={4} maxLength={2000} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
export function ReviewQueue() {
  const p = usePage('/risks/reviews');
  return (
    <>
      {p.warning}
      {p.search}
      <Table
        rowKey="id"
        loading={p.loading}
        scroll={{ x: 620 }}
        pagination={p.pagination}
        dataSource={p.data?.items}
        columns={[
          {
            title: '风险',
            render: (_, r: any) => (
              <Link to={'/risks/' + r.id}>
                {r.code} · {r.title}
              </Link>
            ),
          },
          { title: '复查日期', dataIndex: 'due' },
          {
            title: '进度',
            dataIndex: 'stage',
            render: (s) => <Tag color={s === '复评逾期' ? 'red' : 'blue'}>{s}</Tag>,
          },
        ]}
      />
    </>
  );
}
