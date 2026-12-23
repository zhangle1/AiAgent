"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronRight, CircleAlert, Database, GitCompareArrows, Loader2, ScanLine, Sparkles } from "lucide-react";
import { api, targetLabel, type Target } from "@/lib/performance-monitor-api";
import { PrepareReportButton } from "../../ReportHandoff";
import styles from "./dba.module.css";

type Plan = { id: number; calls: number; averageMs: number; last: string; forced: boolean; operators: string[] };
type Query = { id: number; sql: string; today: number; todayMs: number; yesterday: number;
  yesterdayMs: number | null; changePercent: number | null; plans: Plan[] };
type Cycle = { at: string; victims: number[]; edges: { waiter: number; owner: number; resource: string; mode: string }[] };
type Report = {
  at: string; slowSource?: string; aiEnabled: boolean; answer?: string; setupSql?: string; warnings: Record<string,string>;
  advice: { evidence: string; action: string }[];
  slow: { at: string; kind: string; durationMs: number; reads: number; sql: string }[];
  queries: Query[]; deadlocks: Cycle[];
  missing: { table: string; equality: string; range: string; include: string; hits: number; impact: number; score: number }[];
  duplicates: { table: string; first: string; second: string }[];
};
const tabs = ["诊断摘要","慢 SQL","基线与计划","死锁关系","索引分析"];
const format = (n: number) => n.toLocaleString("zh-CN",{maximumFractionDigits:2});
const time = (date: string) => new Date(date).toLocaleString("zh-CN",{hour12:false,timeZone:"Asia/Shanghai"});
const ms = (n: number | null) => n == null ? "—" : format(n)+" ms";

// Only numeric evidence and local labels go into the chat draft. Never spread a row into the report.
function safeReport(report: Report) {
  const lines = [
    "# SQL Server 脱敏性能证据",
    "采集时间 " + time(report.at) + "（北京时间）。仅含可读样本，缓冲区可能覆盖旧事件。",
    ...(["slow","queries","deadlocks","missing","duplicates"] as const).flatMap((key,i) =>
      report.warnings[key] ? [["慢调用","Query Store","死锁","缺失索引","重复索引"][i] + "数据不可用或不完整。"] : []),
    "## 慢调用",
    ...report.slow.slice(0,8).map((s,i)=>"- S"+(i+1)+" · "+ms(s.durationMs)+" · 逻辑读 "+s.reads+" 页"),
    "## 今日截至采集时与昨日全天的加权均耗时",
    ...report.queries.map(q=>"- Q"+q.id+" · 今日 "+ms(q.todayMs)+"，"+q.today+" 次 · 昨日 "+ms(q.yesterdayMs)+"，"+q.yesterday+" 次。"+
      q.plans.map(p=>"计划 "+p.id+"，两日均耗时 "+ms(p.averageMs)+"，"+p.calls+" 次，"+p.operators.length+" 个可见算子").join("。")),
    "## 死锁与索引",
    "- D1 · 可见死锁 "+report.deadlocks.length+" 次",
    "- I1 · 重复索引候选 "+report.duplicates.length+" 对",
    ...report.missing.slice(0,5).map((m,i)=>"- M"+(i+1)+" · 命中 "+m.hits+" 次 · 预估改善 "+format(m.impact)+"%"),
  ];
  return {name:"sql-server-evidence.md",markdown:lines.join("\n")};
}

export default function DbaView({targets,current,admin,switchTo,initialDatabase}: {
  initialDatabase: string;
  targets: Target[]; current: string; admin: boolean; switchTo: (id: string) => void;
}) {
  const available = targets.filter(t => t.engine==="SQL Server" && t.id !== "demo");
  const selected = available.find(t => t.id === current) ?? available[0];
  if (!selected) return <div className="panel empty">该项目下没有可诊断的 SQL Server 实例。请先在实例管理配置连接和数据库范围。</div>;
  return <Scope key={JSON.stringify([selected.id,selected.databases,selected.paused])}
    initialDatabase={initialDatabase} targets={available} target={selected} admin={admin} switchTo={switchTo}/>;
}

function Scope({targets,target,admin,switchTo,initialDatabase}: {
  initialDatabase: string;
  targets: Target[]; target: Target; admin: boolean; switchTo: (id: string) => void;
}) {
  const [database,choose] = useState(target.databases?.includes(initialDatabase) ? initialDatabase : target.databases?.[0] ?? "");
  const [report,setReport] = useState<Report>();
  const [tab,setTab] = useState(0);
  const [queryId,select] = useState(0);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(),[]);
  async function run(analyze: boolean) {
    const request = new AbortController();
    controller.current?.abort();
    controller.current = request;
    setError("");
    setBusy(true);
    try {
      const next = await api<Report>("diagnostics/dba","POST",{targetId:target.id,database,analyze},request.signal);
      if (!request.signal.aborted) {
        setReport(next);
        select(next.queries[0]?.id ?? 0);
        if (analyze) setTab(0);
      }
    } catch (e) {
      if (!request.signal.aborted) { setReport(undefined); setError((e as Error).message); }
    } finally { if (!request.signal.aborted) setBusy(false); }
  }
  const counts = report && [report.advice.length,report.slow.length,report.queries.length,report.deadlocks.length,
    report.missing.length+report.duplicates.length];
  const warnings = report?.warnings ?? {};
  const selected = report?.queries.find(q => q.id === queryId);
  return <div className={styles.layout}>
    <div className={"panel "+styles.scope}>
      <select className="picker" aria-label="诊断实例" value={target.id} onChange={e=>switchTo(e.target.value)}>
        {targets.map(t=><option key={t.id} value={t.id}>{targetLabel(t)}</option>)}
      </select>
      <select className="picker" aria-label="诊断数据库" value={database} onChange={e=>{
        controller.current?.abort(); setBusy(false); setReport(undefined); setTab(0); setError(""); choose(e.target.value);
      }}>
        {target.databases?.length ? target.databases.map(d=><option key={d}>{d}</option>) : <option value="">连接数据库</option>}
      </select>
      <button className="button primary" onClick={()=>run(false)} disabled={busy || target.paused}>
        {busy ? <Loader2 className="animate-spin" size={15}/> : <ScanLine size={15}/>}{busy ? "正在诊断" : report ? "重新诊断" : "开始诊断"}
      </button>
      {busy && <button className="button" onClick={()=>{controller.current?.abort();setBusy(false);}}>取消</button>}
      {report && <span className={styles.time}>采集于 {time(report.at)} 北京时间</span>}
    </div>
    {error && <div role="alert" className={styles.notice}>{error}</div>}
    {target.paused ? <div className="panel empty">实例已暂停，恢复采集后可运行诊断。</div> : !report ?
      <div className={"panel "+styles.intro}>
        <Database size={26} color="var(--blue)"/>
        <h2>{busy ? "正在读取所选库的诊断证据…" : "按需检查 SQL Server 性能"}</h2>
        <p>读取扩展事件、Query Store 和索引元数据。仅查询当前所选库的诊断范围，无需修改日常采样间隔。</p>
        <p>缺少扩展事件或 Query Store 时，仍会展示其他可用结果。诊断不会自动建索引或修改服务器配置。</p>
      </div> : <>
      <div className="panel">
        <div className={styles.tabs} role="group" aria-label="诊断证据">
          {tabs.map((label,i)=><button key={label} aria-pressed={i===tab} onClick={()=>setTab(i)}>{label}
            <span>{counts?.[i] || ([false,warnings.slow,warnings.queries,warnings.deadlocks,warnings.missing || warnings.duplicates][i] ? "—" : 0)}</span>
          </button>)}
        </div>
        <div className={styles.content}>
          {tab===0 && <>
            {Object.keys(warnings).some(k=>k!=="ai") && <div className={styles.notice}>
              {["slow","queries","deadlocks","missing","duplicates"].map((k,i)=>warnings[k] &&
                <button key={k} onClick={()=>setTab(Math.min(i+1,4))}><CircleAlert size={14}/>{["慢 SQL","基线与计划","死锁","缺失索引","重复索引"][i]} · {warnings[k]}<ChevronRight size={14}/></button>)}
            </div>}
            <h2>优先排查</h2>
            {report.advice.length===0 && <p>可用样本尚未触发排查建议。请核对采集范围与数据源状态。</p>}
            {report.advice.map(a=><button className={styles.advice} key={a.evidence} onClick={()=>{
              setTab(({D:3,S:1,Q:2,I:4,M:4} as Record<string,number>)[a.evidence[0]]);
              if(a.evidence.startsWith("Q")) select(Number(a.evidence.match(/^Q(\d+)/)?.[1]));
            }}><span><strong>{a.evidence}</strong><small>{a.action}</small></span><ChevronRight size={16}/></button>)}
            <div className={styles.ai}>
              <h2><Sparkles size={16}/> AI 自动诊断</h2>
              {admin && report.aiEnabled ? <>
                <p>重新读取证据，仅把脱敏的编号、计数和性能指标交给已配置的模型，不发送 SQL 原文、对象名或执行计划 XML。</p>
                <button className="button" disabled={busy} onClick={()=>run(true)}>生成 AI 诊断</button>
              </> : <p>上方建议来自本地规则，可将脱敏指标带到聊天中继续分析。</p>}
              <div className="row wrap">
                <PrepareReportButton mode="both" redacted load={()=>safeReport(report)}
                  question="请按优先级诊断 SQL Server 性能问题，引用证据编号，区分观测和推测，给出验证步骤。不要执行 SQL。"/>
              </div>
              {warnings.ai && <p role="alert">{warnings.ai}</p>}
              {report.answer && <div className={styles.answer}>{report.answer}</div>}
            </div>
          </>}
          {tab===1 && <>
            <h2>已完成的慢调用</h2>
            <p>{report.slowSource && report.slowSource+" · "}扩展事件环形缓冲区 · 按耗时降序，最多 100 条 · 北京时间。批次和 RPC 按调用统计，与活动请求、计划缓存分开。</p>
            {warnings.slow && <div className={styles.notice}>{warnings.slow}</div>}
            {report.setupSql && admin && <details><summary>查看 DBA 启用脚本</summary>
              <p>请 DBA 在所选库审核后执行。默认捕获 1 秒及以上调用，可能包含业务值。会话独立运行，暂停 AiAgent 采集不会停止它。</p>
              <pre>{report.setupSql}</pre></details>}
            {!report.slow.length && !warnings.slow && <p>当前缓冲区内没有本库的慢调用。旧事件可能已被覆盖。</p>}
            {report.slow.map((s,i)=><details key={i}><summary>S{i+1} · {ms(s.durationMs)} · {s.kind==="rpc_completed"?"RPC":"批次"} · 逻辑读 {format(s.reads)} 页 · {time(s.at)}</summary>
              <pre>{s.sql || "事件未提供 SQL 原文"}</pre></details>)}
          </>}
          {tab===2 && <>
            <h2>今日与昨日对比</h2>
            <p>北京时间 · 今日截至采集时对比昨日全天，按统计分组的最后执行时间归日。均耗时按执行次数加权，按额外耗时优先展示，最多 25 条查询，每条对比最近两份不同计划。</p>
            {warnings.queries && <div className={styles.notice}>{warnings.queries}</div>}
            {!report.queries.length && !warnings.queries && <p>Query Store 暂无今日成功执行的用户语句。</p>}
            {selected && <><div className={styles.split}>
              <div className={styles.list}>{report.queries.map(q=><button key={q.id} aria-pressed={q.id===queryId} onClick={()=>select(q.id)}>
                <strong>Q{q.id}</strong><span>{q.sql}</span><b className={q.changePercent==null?undefined:q.changePercent>0?styles.bad:styles.good}>
                  {q.changePercent==null?"无基线":(q.changePercent>0?"+":"")+format(q.changePercent)+"%"}</b></button>)}</div>
              <div className={styles.detail}>
                <h3>Q{selected.id} · 单次均耗时</h3>
                <p>今日 {ms(selected.todayMs)}（{format(selected.today)} 次） · 昨日 {ms(selected.yesterdayMs)}（{format(selected.yesterday)} 次）</p>
                <pre>{selected.sql}</pre>
                <PlanComparison plans={selected.plans}/>
              </div>
            </div></>}
          </>}
          {tab===3 && <>
            <h2>死锁等待关系</h2>
            <p>system_health 环形缓冲区 · 最近 20 次 · 北京时间。仅显示可归属本库的死锁，箭头由等待方指向持锁方。</p>
            {warnings.deadlocks && <div className={styles.notice}>{warnings.deadlocks}</div>}
            {!warnings.deadlocks && !report.deadlocks.length && <p>当前缓冲区未发现本库死锁。</p>}
            {report.deadlocks.map((cycle,i)=><Deadlock key={i} cycle={cycle} index={i}/>)}
          </>}
          {tab===4 && <>
            <h2>缺失索引候选</h2>
            <p>按优化器估算收益排序，最多 30 条。命中为累计查找与扫描次数，预估改善并非实测加速。</p>
            {warnings.missing && <div className={styles.notice}>{warnings.missing}</div>}
            {!warnings.missing && !report.missing.length && <p>当前 DMV 没有本库的缺失索引建议。</p>}
            {report.missing.map((m,i)=><details key={i}><summary>M{i+1} · {m.table} · {format(m.hits)} 次命中 · 预估改善 {format(m.impact)}%</summary>
              <pre>等值列　{m.equality || "—"}{"\n"}范围列　{m.range || "—"}{"\n"}包含列　{m.include || "—"}{"\n"}收益分　{format(m.score)}</pre></details>)}
            <h2>重复索引候选</h2>
            <p>同一数据空间、键顺序、方向、分区列及包含列相同的非唯一、无筛选非聚集索引，最多 30 对。删除前须核对使用与依赖。</p>
            {warnings.duplicates && <div className={styles.notice}>{warnings.duplicates}</div>}
            {!warnings.duplicates && !report.duplicates.length && <p>未发现符合上述条件的重复索引。</p>}
            {report.duplicates.map((d,i)=><div className={styles.pair} key={i}><strong>I{i+1} · {d.table}</strong><code>{d.first}</code><GitCompareArrows size={16}/><code>{d.second}</code></div>)}
          </>}
        </div>
      </div>
    </>}
  </div>;
}

function PlanComparison({plans}: {plans: Plan[]}) {
  return <>
    <h3>最近使用的不同计划</h3>
    <p>两日内各计划的均耗时。按计划树顺序展示前 60 个物理算子，蓝色标记另一计划未出现的算子。</p>
    {plans.length<2 && <p>仅有一份可用计划，无法对比。</p>}
    <div className={styles.plans}>{plans.map((p,i)=><div key={p.id}>
      <strong>计划 {p.id}{p.forced?" · 已强制":""}</strong>
      <p>{ms(p.averageMs)} · {format(p.calls)} 次</p>
      <p>最近 {time(p.last)}</p>
      {p.operators.length ? p.operators.map((op,j)=><span key={j}
        className={plans[1-i]?.operators.length && !plans[1-i].operators.includes(op)?styles.changed:undefined}>{op}</span>)
        : <p>计划过大或无可读算子</p>}
    </div>)}</div>
  </>;
}

function Deadlock({cycle,index}: {cycle: Cycle; index: number}) {
  const node = (id: number) => <strong className={cycle.victims.includes(id)?styles.victim:styles.node}>
    SPID {id}{cycle.victims.includes(id)?" · 受害者":""}</strong>;
  return <div className={styles.cycle}>
    <h3>D{index+1} · {time(cycle.at)}</h3>
    {cycle.edges.map((edge,i)=><div key={i} className={styles.edge}>{node(edge.waiter)}
      <span>{edge.resource} · {edge.mode}<ArrowRight size={16} aria-label="等待"/></span>{node(edge.owner)}</div>)}
  </div>;
}
