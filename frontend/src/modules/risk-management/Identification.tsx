import { Button, Checkbox, Space, Table, Tabs, Tag, Typography } from 'antd';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../../store/auth';
import { usePage } from '../workspace/Inbox';
import { identificationSources } from './navigation';

const labels: Record<string, string> = {
  finding: '评估不符合项',
  problem: '账户审计问题',
  dossier: '产品合规档案',
};
const descriptions: Record<string, string> = {
  finding: '待处置的不符合项，可沿用评估流程升级为风险。',
  problem: '待处理或处理中的账户问题。登记风险不会改变问题状态。',
  dossier: '当前已确认且结论为不合规或有条件合规的档案。登记风险不会修改档案。',
};
const paths: Record<string, string> = {
  finding: '/findings?findingId=',
  problem: '/account-audit/problems/',
  dossier: '/product-compliance/dossiers/',
};
export default function Identification() {
  const can = useAuthStore((s) => s.hasPermission);
  const [params, set] = useSearchParams();
  const sources = identificationSources(can);
  const source = sources.find((s) => s === params.get('source')) || sources[0];
  const all = params.get('all') === 'true';
  if (!source) return null;
  return (
    <>
      <Typography.Title level={3}>风险识别</Typography.Title>
      <Tabs
        activeKey={source}
        onChange={(source) => set({ source })}
        items={sources.map((key) => ({ key, label: labels[key] }))}
      />
      <Typography.Paragraph type="secondary">
        {all ? '显示全部可见来源，包括已处理和历史记录。' : descriptions[source]}
      </Typography.Paragraph>
      <Sources
        key={source + all}
        source={source}
        all={all}
        toggle={() => set({ source, all: String(!all) })}
      />
    </>
  );
}
function Sources({ source, all, toggle }: { source: string; all: boolean; toggle: () => void }) {
  const can = useAuthStore((s) => s.hasPermission);
  const [params] = useSearchParams();
  const page = usePage('/risks/identification', { source, all });
  const finding = source === 'finding';
  return (
    <>
      <Space wrap align="start">
        {page.search}
        <Checkbox checked={all} onChange={toggle}>
          显示全部记录
        </Checkbox>
        <Button onClick={page.reload}>刷新</Button>
      </Space>
      {page.warning}
      <Table
        rowKey="id"
        scroll={{ x: 790 }}
        loading={page.loading}
        dataSource={page.data?.items}
        pagination={page.pagination}
        columns={[
          {
            title: '来源记录',
            render: (_, row: any) => (
              <>
                <Link to={paths[source] + row.id}>{row.title}</Link>
                {source !== 'dossier' && (
                  <Typography.Paragraph
                    style={{ margin: 0 }}
                    type="secondary"
                    ellipsis={{ rows: 2, expandable: true }}
                  >
                    {row.detail}
                  </Typography.Paragraph>
                )}
              </>
            ),
          },
          { title: '状态 / 结论', dataIndex: 'status', width: 150, render: (s) => <Tag>{s}</Tag> },
          {
            title: '已关联风险',
            width: 150,
            render: (_, row: any) =>
              row.risks.length ? (
                <Link to={'/risk-management/risks?source=' + source + '&sourceId=' + row.id}>
                  {row.risks.length} 项风险
                </Link>
              ) : (
                '暂无可见风险'
              ),
          },
          {
            title: '操作',
            width: 160,
            render: (_, row: any) =>
              finding ? (
                can('findings', 'escalate') && row.actionable ? (
                  <Link to={paths[source] + row.id}>升级为风险</Link>
                ) : (
                  '—'
                )
              ) : can('risks', 'create') ? (
                <Link state={{ identificationQuery: params.toString() }} to={'/risk-management/risks/new?source=' + source + '&sourceId=' + row.id}>
                  {row.risks.length ? '核对并新增' : '登记风险'}
                </Link>
              ) : (
                '—'
              ),
          },
        ]}
      />
    </>
  );
}
