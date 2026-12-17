import { useEffect, useState } from 'react';
import { Alert, Button, Card, Collapse, Input, InputNumber, Modal, Space, Tag, Typography, message } from 'antd';
import api from '../../api/client';
import { RISK_LEVEL } from '../../constants/status';
import { useAuthStore } from '../../store/auth';
import { getApiErrorMessage } from '../../utils/error';
import './scoring.css';

type Config = { likelihood: string[]; impact: string[]; cutoffs: number[] };
type Model = { version: number; config: Config };
const stages = { inherent: '固有风险', residual: '当前剩余风险', target: '目标风险' };
type Stage = keyof typeof stages;
const keys = Object.keys(stages) as Stage[];
const levels = ['low', 'medium', 'high', 'critical'];
type Pair = { likelihood: number; impact: number };
type Assessment = {
  version: number; modelVersion: number; config: Config; actorName: string; createdAt: string;
  scores: Record<Stage, Pair & { score: number; level: string }>; rationale: string;
};
const grade = (config: Config, score: number) => levels[config.cutoffs.filter(v => score >= v).length];

function Matrix({ config, selected, onPick }: { config: Config; selected?: Pair; onPick?: (pair: Pair) => void }) {
  return <div style={{ maxWidth: 550, margin: '12px auto' }}>
    <div className="score-grid">
      <span>可能性 ↑<br />影响 →</span>
      {config.impact.map((label, i) => <span key={i}>{i+1} · {label}</span>)}
      {[5,4,3,2,1].map(l => [
        <span key={'row'+l}>{l} · {config.likelihood[l-1]}</span>,
        ...[1,2,3,4,5].map(i => {
          const level = grade(config, l*i);
          const active = selected?.likelihood === l && selected.impact === i;
          return <button key={l+'-'+i} type="button" className={level} disabled={!onPick}
            aria-label={`可能性 ${l} 影响 ${i}，${l*i} 分，${RISK_LEVEL[level].text}`}
            aria-pressed={active} onClick={() => onPick?.({ likelihood: l, impact: i })}>{l*i}</button>;
        }),
      ])}
    </div>
    <Space wrap>{levels.map((level,i) => <Tag key={level} color={RISK_LEVEL[level].color}>
      {RISK_LEVEL[level].text} {i ? config.cutoffs[i-1] : 1}–{(config.cutoffs[i] ?? 26)-1}
    </Tag>)}</Space>
  </div>;
}

export function ModelButton() {
  const editable = useAuthStore(s => s.hasPermission)('settings', 'update');
  const [model, setModel] = useState<Model>();
  const [busy, setBusy] = useState(false);
  const config = model?.config;
  async function open() {
    setBusy(true);
    try { setModel((await api.get('/risks/scoring-model')).data); }
    catch (e) { message.error(getApiErrorMessage(e, '加载失败')); }
    finally { setBusy(false); }
  }
  async function publish() {
    if (!model) return;
    setBusy(true);
    try {
      await api.put('/risks/scoring-model', config, { headers: { 'If-Match': String(model.version) } });
      message.success('新评分模型已发布');
      setModel(undefined);
    } catch (e) { message.error(getApiErrorMessage(e, '发布失败')); }
    finally { setBusy(false); }
  }
  return <>
    <Button loading={busy} onClick={open}>评分模型</Button>
    <Modal cancelText="取消" centered open={!!model} title={`评分模型 V${model?.version}`} width={660} onCancel={() => setModel(undefined)}
      okText="发布新版本" onOk={publish} confirmLoading={busy} footer={editable ? undefined : null}>
      {model && config && <>
        <p>可能性 × 影响。新版本仅用于后续评估，历史评估与登记等级保持不变。</p>
        {editable && <>
          <Space wrap>{config.cutoffs.map((v,i) => <label key={i}>{RISK_LEVEL[levels[i+1]].text}级起分
            <InputNumber min={2} max={25} precision={0} value={v} onChange={n => setModel({ ...model, config: {
              ...config, cutoffs: config.cutoffs.map((x,j) => i === j ? n ?? 2 : x),
            } })} /></label>)}</Space>
          {(['likelihood','impact'] as const).map(axis => <div key={axis} className="score-labels">
            {config[axis].map((v,i) => <label key={i}>{axis === 'impact' ? '影响' : '可能性'} {i+1}
              <Input maxLength={30} value={v} onChange={e => setModel({ ...model, config: {
                ...config, [axis]: config[axis].map((x,j) => i === j ? e.target.value : x),
              } })} /></label>)}
          </div>)}
        </>}
        <Matrix config={config} />
      </>}
    </Modal>
  </>;
}

function Snapshot({ item }: { item: Assessment }) {
  return <>
    <Typography.Text type="secondary">评估 V{item.version} · {item.actorName} · {new Date(item.createdAt).toLocaleString()} · 模型 V{item.modelVersion}</Typography.Text>
    <div className="score-stages">{keys.map(key => {
      const { likelihood, impact, score, level } = item.scores[key];
      return <div key={key}>{stages[key]} <Tag color={RISK_LEVEL[level].color}>{score} 分 · {RISK_LEVEL[level].text}</Tag>
        <div>{likelihood} {item.config.likelihood[likelihood-1]} × {impact} {item.config.impact[impact-1]}</div>
      </div>;
    })}</div>
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.rationale}</p>
    <details><summary>查看当时的评分矩阵</summary><Matrix config={item.config} /></details>
  </>;
}

export function AssessmentPanel({ risk, reload }: { risk: { id: string; status: string; canAssess: boolean; lockVersion: number }; reload: () => Promise<void> }) {
  const can = useAuthStore(s => s.hasPermission);
  const [items, setItems] = useState<Assessment[]>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  const [model, setModel] = useState<Model>();
  const [scores, setScores] = useState<Partial<Record<Stage, Pair>>>({});
  const [stage, setStage] = useState<Stage>('inherent');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const url = `/risks/${risk.id}/assessments`;
  useEffect(() => {
    let current = true;
    setError('');
    api.get(url).then(({ data }) => { if (current) setItems(data); })
      .catch(e => { if (current) setError(getApiErrorMessage(e, '评估加载失败')); });
    return () => { current = false; };
  }, [url, attempt]);
  const latest = items?.[0];
  async function start() {
    setBusy(true);
    try {
      setModel((await api.get('/risks/scoring-model')).data);
      setScores(latest?.scores ?? {});
      setStage('inherent');
      setReason('');
    } catch (e) { message.error(getApiErrorMessage(e, '模型加载失败')); }
    finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true);
    try {
      await api.post(url, { modelVersion: model?.version, scores, rationale: reason }, { headers: { 'If-Match': String(risk.lockVersion) } });
      setModel(undefined);
      message.success('评估已保存');
      await reload();
    } catch (e) { message.error(getApiErrorMessage(e, '操作失败，请刷新后核对')); }
    finally { setBusy(false); }
  }
  async function older() {
    if (!items?.length) return;
    setBusy(true);
    try { setItems([...items, ...(await api.get(url, { params: { before: items[items.length-1].version } })).data]); }
    catch (e) { message.error(getApiErrorMessage(e, '读取失败')); }
    finally { setBusy(false); }
  }
  const editable = risk.canAssess && can('risks','update') && ['open','accepted','remediating','pending_verification'].includes(risk.status);
  return <Card title="量化评估" style={{ marginBottom: 18 }} loading={!items && !error}
    extra={editable && items && <Button type="primary" loading={busy} onClick={start}>{latest ? '重新评估' : '开始评估'}</Button>}>
    {error ? <Alert type="error" message={error} action={<Button onClick={() => retry(n => n + 1)}>重试</Button>} /> : latest ? <Snapshot item={latest} /> : '待评估 · 暂无量化记录，沿用登记等级'}
    {items && items.length > 1 && <Collapse style={{ marginTop: 12 }} items={[{ key: 'history', label: `历史评估（${items[0].version-1}）`,
      children: <Space direction="vertical" style={{ width:'100%' }}>
        {items.slice(1).map(item => <Snapshot key={item.version} item={item} />)}
        {items[items.length-1].version > 1 && <Button loading={busy} onClick={older}>加载更早版本</Button>}
      </Space> }]} />}
    <Modal cancelText="取消" centered title={`量化评估 · 模型 V${model?.version}`} open={!!model} width={680} onCancel={() => setModel(undefined)}
      okText="保存评估" confirmLoading={busy} okButtonProps={{ disabled: !reason.trim() || keys.some(k => !scores[k]) }} onOk={submit}>
      {model && <>
        <p>固有风险按未采取控制措施时估算，当前剩余风险考虑现有措施，目标风险按计划完成后估算。选择阶段后点击矩阵打分。</p>
        {latest && latest.modelVersion !== model.version && <Alert type="warning" message="评分模型已更新，请重新核对各项取值。" />}
        <div className="score-stages">{keys.map(k => {
          const pair = scores[k];
          const score = pair && pair.impact * pair.likelihood;
          return <Button key={k} type={k === stage ? 'primary' : 'default'} onClick={() => setStage(k)}>
            {stages[k]} {score ? `${score} · ${RISK_LEVEL[grade(model.config,score)].text}` : '待选'}
          </Button>;
        })}</div>
        <Matrix config={model.config} selected={scores[stage]} onPick={pair => setScores({ ...scores, [stage]: pair })} />
        <label>评估依据<Input.TextArea rows={3} maxLength={2000} placeholder="说明原始暴露、现有控制措施及目标依据" value={reason} onChange={e => setReason(e.target.value)} /></label>
      </>}
    </Modal>
  </Card>;
}
