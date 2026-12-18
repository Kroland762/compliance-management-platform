import dayjs from 'dayjs';
import { useSearchParams } from 'react-router-dom';
import { useState, useEffect, useRef } from 'react';
import { Table, Button, Tag, Select, Typography, message, DatePicker, Input } from 'antd';
import { ExportOutlined, SearchOutlined } from '@ant-design/icons';
import { problemApi, type Problem } from '../../api/account';
import { getApiErrorMessage } from '../../utils/error';
import { useAuthStore } from '../../store/auth';
import ProblemDetail from './ProblemDetail';

const { Text } = Typography;
const { RangePicker } = DatePicker;

const severityColors: Record<string, string> = { HIGH: 'red', MEDIUM: 'orange', LOW: 'green' };
const severityLabels: Record<string, string> = { HIGH: '高', MEDIUM: '中', LOW: '低' };
const statusColors: Record<string, string> = { PENDING: 'red', PROCESSING: 'orange', RESOLVED: 'green', AUTO_RESOLVED: 'blue', FALSE_POSITIVE: 'default', IGNORED: 'default' };
const statusLabels: Record<string, string> = { PENDING: '待处理', PROCESSING: '处理中', RESOLVED: '已解决', AUTO_RESOLVED: '复查关闭', FALSE_POSITIVE: '误报', IGNORED: '已忽略' };

export default function ProblemList() {
  const can = useAuthStore((state) => state.hasPermission);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useSearchParams();
  const page = Math.max(1, parseInt(query.get('page') || '', 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(query.get('pageSize') || '', 10) || 20));
  const severityFilter = query.get('severity') || '';
  const statusFilter = query.get('status') || '';
  const ruleIdFilter = query.get('ruleId') || '';
  const search = query.get('search') || '';
  const from = query.get('dateFrom');
  const to = query.get('dateTo');
  const dateRange = from && to && dayjs(from).isValid() && dayjs(to).isValid() ? [from, to] : null;
  const [keyword, setKeyword] = useState(search);
  const latest = useRef(0);
  const update = (fields: Record<string, string | number | undefined>) => {
    const next = new URLSearchParams(query);
    next.delete('page');
    for (const [key, value] of Object.entries(fields)) {
      if (value) next.set(key, String(value));
      else next.delete(key);
    }
    setQuery(next, { replace: true });
  };

  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Detail Drawer
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const filters = () => {
    const params: Record<string, string> = {};
    if (severityFilter) params.severity = severityFilter;
    if (statusFilter) params.status = statusFilter;
    if (ruleIdFilter) params.ruleId = ruleIdFilter;
    if (search) params.search = search;
    if (dateRange) {
      params.dateFrom = dateRange[0];
      params.dateTo = dateRange[1];
    }
    return params;
  };

  const fetchProblems = () => {
    const request = ++latest.current;
    setLoading(true);
    problemApi.list({ ...filters(), page, pageSize })
      .then((res: any) => {
        if (request !== latest.current) return;
        setProblems(res.data?.items || []);
        setTotal(res.data?.pagination?.total || 0);
      })
      .catch(() => request === latest.current && message.error('获取问题列表失败'))
      .finally(() => { if (request === latest.current) setLoading(false); });
  };

  useEffect(() => {
    setSelectedIds([]);
    setKeyword(search);
    fetchProblems();
    return () => { latest.current++; };
  }, [query]);
  const handleSearch = () => update({ search: keyword.trim() });

  const handleBulkUpdate = async (status: string) => {
    if (selectedIds.length === 0) {
      message.warning('请先选择问题');
      return;
    }
    try {
      await problemApi.bulkUpdate({ ids: selectedIds, status });
      message.success(`已将 ${selectedIds.length} 个问题标记为${statusLabels[status]}`);
      setSelectedIds([]);
      fetchProblems();
    } catch (err: any) {
      message.error(getApiErrorMessage(err, '批量更新失败'));
    }
  };

  const handleExport = async () => {
    try {
      const res = await problemApi.export(filters());
      const url = window.URL.createObjectURL(new Blob([res as any], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'problems-export.csv';
      a.click();
      window.URL.revokeObjectURL(url);
      message.success('导出成功');
    } catch {
      message.error('导出失败');
    }
  };

  const columns = [
    {
      title: '账户ID', dataIndex: 'accountId', width: 120,
      render: (v: string) => <Text code>{v}</Text>,
    },
    {
      title: '账户名', dataIndex: 'accountName', width: 130,
      render: (v: string, record: Problem) => (
        <a onClick={() => { setDetailId(record.id); setDetailVisible(true); }} style={{ fontWeight: 500 }}>{v}</a>
      ),
    },
    {
      title: '规则', dataIndex: 'ruleName', width: 150, ellipsis: true,
    },
    {
      title: '问题描述', dataIndex: 'problemDescription', width: 200, ellipsis: true,
    },
    {
      title: '严重度', dataIndex: 'severity', width: 75,
      render: (v: string) => <Tag color={severityColors[v]}>{severityLabels[v]}</Tag>,
    },
    {
      title: '状态', dataIndex: 'status', width: 85,
      render: (v: string) => <Tag color={statusColors[v]}>{statusLabels[v]}</Tag>,
    },
    {
      title: '首次检测', dataIndex: 'firstDetectedAt', width: 150,
      render: (v: string) => v ? new Date(v).toLocaleString('zh-CN') : '-',
    },
    {
      title: '操作', width: 80,
      render: (_: any, record: Problem) => (
        <Button size="small" onClick={() => { setDetailId(record.id); setDetailVisible(true); }}>
          详情
        </Button>
      ),
    },
  ];

  return (
    <div>
      {/* Filters */}
      <div className="filter-toolbar">
        <div className="filter-toolbar-content">
          <Input
            placeholder="搜索账户或描述"
            prefix={<SearchOutlined style={{ color: '#AEAEB2' }} />}
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            onPressEnter={handleSearch}
            style={{ width: 200 }}
            allowClear
          />
          <Select
            placeholder="严重度"
            value={severityFilter || undefined}
            onChange={v => { update({ severity: v, search: keyword.trim() }); }}
            allowClear
            style={{ width: 100 }}
            options={[
              { value: 'HIGH', label: '高' },
              { value: 'MEDIUM', label: '中' },
              { value: 'LOW', label: '低' },
            ]}
          />
          <Select
            placeholder="状态"
            value={statusFilter || undefined}
            onChange={v => { update({ status: v, search: keyword.trim() }); }}
            allowClear
            style={{ width: 110 }}
            options={[
              { value: 'PENDING', label: '待处理' },
              { value: 'PROCESSING', label: '处理中' },
              { value: 'RESOLVED', label: '已解决' },
              { value: 'FALSE_POSITIVE', label: '误报' },
            ]}
          />
          <RangePicker
            size="middle"
            placeholder={['开始日期', '结束日期']}
            style={{ width: 240 }}
            value={dateRange ? [dayjs(dateRange[0]), dayjs(dateRange[1])] : null}
            onChange={(_, dates) => update({ dateFrom: dates[0], dateTo: dates[1], search: keyword.trim() })}
          />
          <Button onClick={handleSearch}>查询</Button>
          {can('problems', 'export') && <Button icon={<ExportOutlined />} onClick={handleExport}>导出</Button>}
        </div>
      </div>

      {/* Bulk Actions */}
      {can('problems', 'update') && selectedIds.length > 0 && (
        <div style={{
          marginBottom: 12,
          padding: '8px 12px',
          background: 'rgba(0,122,255,0.06)',
          borderRadius: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}>
          <Text strong style={{ fontSize: 13 }}>已选 {selectedIds.length} 项</Text>
          <Button size="small" onClick={() => handleBulkUpdate('RESOLVED')}>标记为已解决</Button>
          <Button size="small" onClick={() => handleBulkUpdate('PROCESSING')}>标记为处理中</Button>
          <Button size="small" onClick={() => handleBulkUpdate('FALSE_POSITIVE')}>标记为误报</Button>
          <Button size="small" onClick={() => setSelectedIds([])}>取消选择</Button>
        </div>
      )}

      <Table
        columns={columns}
        dataSource={problems}
        rowKey="id"
        loading={loading}
        size="small"
        scroll={{ x: 1000 }}
        rowSelection={can('problems', 'update') ? {
          selectedRowKeys: selectedIds,
          onChange: (keys) => setSelectedIds(keys as string[]),
        } : undefined}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: (t) => `共 ${t} 条`,
          onChange: (p, ps) => { update({ page: p, pageSize: ps }); },
        }}
      />

      <ProblemDetail
        visible={detailVisible}
        problemId={detailId}
        onClose={() => { setDetailVisible(false); setDetailId(null); }}
        onStatusUpdated={fetchProblems}
      />
    </div>
  );
}
