import { useState } from "react";
import {
  Activity,
  AlarmClock,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  CirclePause,
  Cpu,
  Database,
  HardDrive,
  MemoryStick,
  Network,
  Server,
  Timer,
  TriangleAlert,
} from "lucide-react";
import {
  DataSet,
  Frame,
  Target,
  Point,
  Host,
  fixed,
  time,
  Row,
  stamp,
} from "@/lib/performance-monitor-api";
import Trend, { Spark, Metric } from "./Trend";
import { Selection } from "./Requests";

export function Overview({
  data,
  target,
  go,
  select,
}: {
  data: DataSet;
  target: Target;
  go: (i: number) => void;
  select: (t: number) => void;
}) {
  const p = data.points.at(-1)!,
    frame = data.frame!,
    chain = frame.chains[0];
  const root =
    chain && !chain.remoteInstance
      ? frame.rows.find((r) => r.sid === chain.root)
      : null;
  const priority =
    chain &&
    data.events.some(
      (e) =>
        e.kind === "block" &&
        e.sid === chain.root &&
        e.hits >= 2 &&
        e.last === p.at,
    );
  const cards = [
    ["活动请求", "active", Activity, "blue", "个"],
    ["长请求", "slow", Timer, "orange", "个"],
    ["被阻塞请求", "blocked", CirclePause, "red", "个"],
    ["最长等待", "longest", AlarmClock, "purple", "秒"],
  ] as const;
  return (
    <>
      <div className="metrics">
        {cards.map(([title, key, Icon, tone, unit]) => {
          const values = data.points.filter((p) => !p.error).map((p) => p[key]);
          return (
            <button
              className="panel metric"
              key={key}
              onClick={() => go(key === "longest" || key === "blocked" ? 2 : 1)}
            >
              <div className="row">
                <span className={"metric-icon " + tone}>
                  <Icon size={18} />
                </span>
                {title}
              </div>
              <div className="value">
                {p.error ? "—" : p[key]} <small>{unit}</small>
              </div>
              <div className="note">
                {key === "slow"
                  ? "阈值 ≥ " + target.warn + " s"
                  : "区间峰值　" + (values.length ? Math.max(...values) : "—")}
              </div>
              {values.length > 1 && !p.error && (
                <Spark points={data.points} field={key} />
              )}
            </button>
          );
        })}
      </div>
      <div className="overview">
        <section className="panel plot">
          <div className="panel-head">
            <h2>请求趋势</h2>
            <button className="link subtle" onClick={() => go(4)}>
              历史回放 <ArrowUpRight size={15} />
            </button>
          </div>
          <Trend
            points={data.points}
            fields={["active", "slow", "blocked"]}
            select={select}
          />
        </section>
        <section className="panel diagnosis">
          <div className="panel-head">
            <h2>诊断摘要</h2>
            <span className="muted text-xs">{time(p.at)}</span>
          </div>
          <div className="diagnostic-body">
            {p.error ? (
              <>
                <h3 className="critical">数据中断</h3>
                <p>{p.error}。当前无法判断请求是否已恢复。</p>
              </>
            ) : chain ? (
              <>
                <div className="row">
                  <span
                    className={"metric-icon " + (priority ? "red" : "orange")}
                  >
                    <TriangleAlert size={19} />
                  </span>
                  <h3>
                    {chain.cycle
                      ? "发现循环等待"
                      : chain.count + " 个请求被阻塞"}
                  </h3>
                  <span className={"tag " + (priority ? "red" : "orange")}>
                    {priority ? "高优先级" : "关注"}
                  </span>
                </div>
                <p>
                  最长等待 <b>{chain.longest} 秒</b>，
                  {chain.cycle ? (
                    "等待关系形成环路。"
                  ) : (
                    <>
                      阻塞源为
                      {chain.remoteInstance
                        ? "远端实例 " + chain.remoteInstance
                        : ""}
                      会话 <b>{chain.root}</b>。
                      {root?.idle ? "该会话当前空闲" : ""}
                      {root?.transaction
                        ? (root.idle ? "，" : "") + "存在未提交事务。"
                        : root?.idle
                          ? "。"
                          : ""}
                    </>
                  )}
                </p>
                <div className="advice">
                  {root?.program
                    ? "建议联系 " + root.program + " 维护人员，"
                    : "建议联系 DBA，"}
                  {root?.transaction
                    ? "优先核查事务提交和回滚路径。"
                    : "核查等待类型与锁持有情况。"}
                </div>
              </>
            ) : (
              <>
                <div className="row">
                  <CheckCircle2 className="text-emerald-600" size={21} />
                  <h3>当前未发现阻塞</h3>
                </div>
                <p>
                  本次观测到 {p.active} 个活动请求，其中 {p.slow}{" "}
                  个已达到长请求阈值。
                </p>
                <div className="advice">
                  {p.slow
                    ? "建议结合等待类型和主机负载，检查长请求的资源消耗。"
                    : !p.active && frame.recentSql?.rows.length
                      ? `计划缓存中有 ${frame.recentSql.rows.length} 条最近已完成的 SQL，可在下方查看。`
                      : "可通过历史回放定位用户反馈的卡顿时间。"}
                </div>
              </>
            )}
            <button className="link mt-auto" onClick={() => go(chain ? 2 : 1)}>
              {chain ? "查看阻塞链" : "查看实时 SQL"} <ArrowRight size={16} />
            </button>
          </div>
        </section>
      </div>
    </>
  );
}

export function Chains({
  frame,
  inspect,
}: {
  frame: Frame;
  inspect: (s: Selection) => void;
}) {
  function node(
    sid: number,
    path: number[],
    row?: Row,
    remote?: number | null,
  ): React.ReactNode {
    const children = frame.rows.filter(
      (r) => r.blocker === sid && r.remoteInstance === (remote ?? null),
    );
    const stop = path.includes(sid) || path.length >= 32;
    const content = (
      <>
        <Database size={17} />
        <strong>
          {remote ? "实例 " + remote + " / " : ""}会话 {sid}
        </strong>
        {row && (
          <>
            {row.program}
            <span
              className={
                "tag " +
                (row.idle ? "orange" : row.blocker > 0 ? "red" : "green")
              }
            >
              {row.idle ? "空闲" : row.wait || "执行中"}
            </span>
            {row.transaction && <span className="critical">未提交事务</span>}
            {row.wait && row.waitSeconds + " s"}
          </>
        )}
        {stop ? "已展开或达到深度上限" : !row ? "未获取源会话详情" : ""}
      </>
    );
    return (
      <div key={row?.key ?? sid} className="branch">
        {children.length && !stop ? (
          <details open={path.length < 2}>
            <summary>
              {content}
              <span className="muted">直接等待 {children.length}</span>
            </summary>
            {row && (
              <button
                className="link ml-6 my-2"
                onClick={() => inspect({ row, at: frame.at })}
              >
                会话详情 <ChevronRight size={14} />
              </button>
            )}
            {children.map((c) => node(c.sid, [...path, sid], c))}
          </details>
        ) : (
          <button
            className="leaf"
            disabled={!row}
            onClick={() => row && inspect({ row, at: frame.at })}
          >
            {content}
          </button>
        )}
      </div>
    );
  }
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>阻塞链</h2>
        <span className="muted">{stamp(frame.at)}</span>
      </div>
      {!frame.chains.length && (
        <div className="empty">{frame.error || "本次采样未发现会话阻塞"}</div>
      )}
      <div className="scroller">
        {frame.chains.map((c) => (
          <div className="tree" key={c.root + "/" + c.remoteInstance}>
            <h3>
              {c.cycle ? "循环等待" : "阻塞源 " + c.root} · 影响 {c.count}{" "}
              个请求 · 最长等待 {c.longest} 秒
            </h3>
            {node(
              c.root,
              [],
              c.remoteInstance
                ? undefined
                : frame.rows.find((r) => r.sid === c.root),
              c.remoteInstance,
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function HostView({
  host,
  points,
  select,
  target,
}: {
  host: Host | null;
  points: Point[];
  select: (t: number) => void;
  target: Target;
}) {
  const [field, setField] = useState<Metric>("cpu");
  const list = [
    ["CPU 使用率", "cpu", "%", Cpu],
    ["可用内存", "availableGb", "GB", MemoryStick],
    ["磁盘延迟", "diskMs", "ms", HardDrive],
    ["网卡发送", "tx", "Mbps", Network],
  ] as const;
  return (
    <>
      {!host && (
        <div className="panel empty">
          <Server className="mx-auto mb-3" />
          主机指标未接入或数据已过期
          <p className="mt-2">
            {target.hostId
              ? "请核查探针状态、采样时钟与绑定的主机 ID " + target.hostId
              : "添加实例时可填写探针主机 ID"}
          </p>
        </div>
      )}
      <div className="metrics">
        {list.map(([label, k, u, Icon]) => (
          <button
            key={k}
            className={"panel metric " + (field === k ? "selected" : "")}
            onClick={() => setField(k)}
          >
            <div className="row">
              <Icon size={18} />
              {label}
            </div>
            <div className="value">
              {fixed(host?.[k])} <small>{u}</small>
            </div>
          </button>
        ))}
      </div>
      <section className="panel plot">
        <div className="panel-head">
          <h2>资源趋势</h2>
          <span className="muted">
            {host?.hostId} {host && time(host.at)}
          </span>
        </div>
        <Trend
          points={points}
          fields={field === "tx" ? ["rx", "tx"] : [field]}
          select={select}
        />
      </section>
      {host && (
        <div className="split">
          <section className="panel scroller">
            <div className="panel-head">
              <h2>进程负载</h2>
            </div>
            <table>
              <thead>
                <tr>
                  <th>进程</th>
                  <th>PID</th>
                  <th>CPU</th>
                  <th>内存 (MB)</th>
                  <th>读取 KB</th>
                  <th>写入 KB</th>
                </tr>
              </thead>
              <tbody>
                {host.processes.map((p, i) => (
                  <tr key={i}>
                    <td>{p.name}</td>
                    <td>{p.pid ?? "—"}</td>
                    <td>{fixed(p.cpu)}%</td>
                    <td>{fixed(p.memoryMb)}</td>
                    <td>
                      {p.readBytes == null ? "—" : fixed(p.readBytes / 1024)}
                    </td>
                    <td>
                      {p.writtenBytes == null
                        ? "—"
                        : fixed(p.writtenBytes / 1024)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="panel scroller">
            <div className="panel-head">
              <h2>网卡明细</h2>
            </div>
            <table>
              <thead>
                <tr>
                  <th>网卡</th>
                  <th>接收 (Mbps)</th>
                  <th>发送 (Mbps)</th>
                </tr>
              </thead>
              <tbody>
                {host.networks.map((p) => (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td>{fixed(p.rx)}</td>
                    <td>{fixed(p.tx)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </>
  );
}
