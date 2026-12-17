import { Apply,PlanHistory,useGoverned } from '../modules/assessment/Governance';
import { useAuthStore } from '../store/auth';
import { useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, message, Modal, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlayCircleOutlined, PlusOutlined } from '@ant-design/icons';
import apiClient from '../api/client';
import { getApiErrorMessage } from '../utils/error';

export default function AssessmentPlans() {
  const governed=useGoverned();
  const can=useAuthStore(s=>s.hasPermission);
  const [editing,edit]=useState<any>();
  const [items, setItems] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [preview,setPreview]=useState('');
  const [form] = Form.useForm();
  async function all(url:string){
    const rows:any[]=[];
    for(let page=1;;page++){
      const {data}=await apiClient.get(url,{params:{page,pageSize:100}});
      rows.push(...data.items);
      if(!data.items.length||rows.length>=data.pagination.total)return rows;
    }
  }
  const load=()=>all('/assessment-plans').then(setItems).catch(()=>message.error('计划加载失败'));
  useEffect(() => {
    load();
    if(can('tasks','read'))void all('/tasks').then(setTasks).catch(()=>message.error('项目加载失败'));
  }, []);

  const create = async (values: any) => {
    try {
      const source = tasks.find((task) => task.id === values.sourceTaskId);
      const [scope, matrix]: any[] = await Promise.all([
        apiClient.get(`/tasks/${values.sourceTaskId}/assets`),
        apiClient.get(`/tasks/${values.sourceTaskId}/plan-matrix`),
      ]);
      const save=editing ? (body:any)=>apiClient.put('/assessment-plans/'+editing.id,{...body,lockVersion:editing.lockVersion}) :
        (body:any)=>apiClient.post('/assessment-plans',body);
      await save({
        oneTime:!!values.oneTime,deadlineDays:values.deadlineDays,
        name: values.name,
        templateId: source.templateId,
        assessmentType: source.assessmentType,
        defaultDepartmentId: source.departmentId,
        cronExpression: values.cronExpression,
        timeZone: 'Asia/Shanghai',
        enabled: true,
        scopeSnapshot: (scope.data?.items || []).map((entry: any) => ({ assetId: entry.assetId })),
        matrixSnapshot: (matrix.data?.items || []).map((entry: any) => ({
          controlPointId: entry.controlPointId,
          assetId: entry.assetId,
          assignedTo: entry.assignedTo,
          responsibleDepartmentId: entry.responsibleDepartmentId,
        })),
      });
      message.success('周期评估计划已创建');
      edit(null);setOpen(false);
      form.resetFields();
      load();
    } catch (error) {
      message.error(getApiErrorMessage(error, '创建计划失败'));
    }
  };

  const trigger = async (id: string) => {
    try {
      const response: any = await apiClient.post(`/assessment-plans/${id}/trigger`);
      message.success(response.data?.status === 'requires_attention'
        ? '计划需要处理资产变化'
        : '已生成评估草稿，请确认范围和人员后发布');
      load();
    } catch (error) {
      message.error(getApiErrorMessage(error, '触发失败'));
    }
  };

  const toggle = async (plan: any, enabled: boolean) => {
    try {
      await apiClient.put(`/assessment-plans/${plan.id}`, { enabled,lockVersion:plan.lockVersion });
      load();
    } catch (error) {
      message.error(getApiErrorMessage(error, '更新失败'));
    }
  };

  return (
    <div>
      <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 20 }}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>评估计划</Typography.Title>
          <Typography.Text type="secondary">保存标准版本、资产范围和控制项矩阵快照，按计划自动创建评估</Typography.Text>
        </div>
        {can('assessment_plans','create') && <Button type="primary" icon={<PlusOutlined />} onClick={() => {edit(null);form.resetFields();setOpen(true);}}>新建计划</Button>}
      </Space>
      <Table
        rowKey="id"
        scroll={{x:1100}} dataSource={items}
        columns={[
          { title: '计划名称', dataIndex: 'name' },
          { title:'执行规则',render:(_,p)=>(p.oneTime?'单次 · ':'周期 · ')+p.cronExpression+' · '+p.deadlineDays+'天' },
          { title: '资产快照', width: 100, render: (_, plan) => plan.scopeSnapshot?.length || 0 },
          { title: '单元快照', width: 100, render: (_, plan) => plan.matrixSnapshot?.length || 0 },
          { title: '状态', width: 100, render: (_, plan) => <Tag color={plan.enabled ? 'green' : 'default'}>{plan.enabled ? '启用' : '停用'}</Tag> },
          {
            title: '操作',
            width: 190,
            render: (_, plan) => (
              <Space>
                <PlanHistory id={plan.id}/>
                {can('assessment_plans','update') && <>
                  <Button size="small" onClick={()=>{edit(plan);form.setFieldsValue(plan);setOpen(true);}}>修订</Button>
                  {governed && !plan.enabled ? <Apply kind="plan" id={plan.id} done={load}/> :
                  <Switch size="small" checked={plan.enabled} onChange={(checked) => toggle(plan, checked)} />}
                </>}
                {can('assessment_plans','execute') && <Button size="small" icon={<PlayCircleOutlined />} disabled={!plan.enabled} onClick={() => trigger(plan.id)}>立即触发</Button>}
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing?"修订计划":"新建评估计划"} open={open} onCancel={() => setOpen(false)} onOk={() => form.submit()} destroyOnClose>
        <Form form={form} layout="vertical" onValuesChange={()=>setPreview('')} onFinish={create} preserve={false}>
          <Form.Item name="name" label="计划名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="sourceTaskId" label="复制已配置评估的范围与矩阵" rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={tasks.filter((task) => task.publishedAt).map((task) => ({ value: task.id, label: task.name || task.assessmentTarget }))} />
          </Form.Item>
          <Form.Item name="oneTime" label="仅执行一次" valuePropName="checked"><Switch/></Form.Item>
          <Form.Item name="deadlineDays" label="生成项目后的完成天数" initialValue={30} rules={[{required:true}]}><InputNumber min={1} max={3650} precision={0}/></Form.Item>
          <Form.Item name="cronExpression" label="Cron 表达式" rules={[{ required: true }]} initialValue="0 9 1 * *">
            <Input placeholder="例如：每月1日9点 0 9 1 * *" />
          </Form.Item>
          <Button onClick={async()=>{
            try{
              const {data}=await apiClient.get('/assessment-plans/preview',{params:{expression:form.getFieldValue('cronExpression')}});
              setPreview(new Date(data.next).toLocaleString('zh-CN',{timeZone:data.timeZone})+' '+data.timeZone);
            }catch{setPreview('请检查 Cron 表达式');}
          }}>预览下次执行时间</Button> {preview}
        </Form>
      </Modal>
    </div>
  );
}
