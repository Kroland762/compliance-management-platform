import { Navigate, useLocation } from 'react-router-dom';
import { Result } from 'antd';
import { DashboardOutlined, WarningOutlined, PlusOutlined, ToolOutlined, FormOutlined } from '@ant-design/icons';
import { useAuthStore } from '../../store/auth';

type Can = (resource: string, action: string) => boolean;
export const base = '/risk-management';
export function riskQueues(can: Can) {
  return [
    ...(can('risks', 'read') && can('risks', 'confirm') ? ['riskConfirm'] : []),
    ...(can('remediation_actions', 'read') ? ['remediate'] : []),
    ...(can('remediation_actions', 'read') && (can('risks', 'verify') || can('remediation_actions', 'verify')) ? ['verify'] : []),
  ];
}

export function identificationSources(can:Can) {
 if(!can('risks','read'))return [];
 return [...(can('findings','read')?['finding']:[]),...(can('product_dossiers','read')?['dossier']:[]),...(can('problems','read')?['problem']:[])];
}

export function riskMenu(can: Can) {
  const items = [
    { key: base + '/dashboard', icon: <DashboardOutlined />, label: '风险驾驶舱', visible: can('risks', 'read') },
    { key: base + '/identification', icon:<FormOutlined/>, label:'风险识别', visible:identificationSources(can).length>0 },
    { key: base + '/risks', icon: <WarningOutlined />, label: '风险台账', visible: can('risks', 'read') },
    { key: base + '/risks/new', icon: <PlusOutlined />, label: '新增风险', visible: can('risks', 'create') },
    { key: base + '/actions', icon: <ToolOutlined />, label: '整改行动', visible: can('remediation_actions', 'read') },
    { key: base + '/work-items', icon: <FormOutlined />, label: '我的风险待办', visible: riskQueues(can).length > 0 || (can('risks','read') && can('risks','accept')) },
  ];
  return items.filter(item => item.visible).map(({ key, icon, label }) => ({ key, icon, label }));
}

export function RiskEntry({ children }: { children?: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  const menu = riskMenu(useAuthStore(s => s.hasPermission));
  const path = pathname.replace(/\/$/, '');
  if (children && menu.some(item => item.key === path)) return <>{children}</>;
  if (!menu.length) return <Result status="403" title="无权访问此页面" />;
  const params = new URLSearchParams(search);
  const page = path === '/remediation-actions' || (path === '/governance' && params.get('tab') === 'remediation')
    ? '/actions' : path === '/governance' || path === '/risks' ? '/risks' : '';
  const target = menu.find(item => item.key === base + page) ?? menu[0];
  return <Navigate replace to={{ pathname: target.key, search, hash }} state={{ legacy: path === '/governance' }} />;
}
