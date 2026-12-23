import { useState } from "react";
import { fixed, stamp, Host } from "@/lib/performance-monitor-api";
import { Report } from "../../lib/diagnostics";
import Trend, { Metric } from "../Trend";
import SqlText from "../SqlText";
function ValueTable({
  head,
  rows,
}: {
  head: string[];
  rows: React.ReactNode[][];
}) {
  const [index, set] = useState(0);
  const page = Math.min(index, Math.max(0, Math.ceil(rows.length / 20) - 1));
  return !rows.length ? (
    <div className="empty">当前时段没有匹配记录</div>
  ) : (
    <>
      <div className="scroller">
        <table>
          <thead>
            <tr>
              {head.map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(page * 20, page * 20 + 20).map((row, i) => (
              <tr key={i}>
                {row.map((v, j) => (
                  <td key={j} title={typeof v === "string" ? v : undefined}>
                    {v || v === 0 ? v : "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 20 && (
        <div className="pages">
          <button
            className="button"
            disabled={page === 0}
            onClick={() => set(page - 1)}
          >
            上一页
          </button>
          {page + 1}/{Math.ceil(rows.length / 20)}
          <button
            className="button"
            disabled={page * 20 + 20 >= rows.length}
            onClick={() => set(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </>
  );
}
function ProcessPanel({ hosts }: { hosts: Host[] }) {
  const [idx, choose] = useState(hosts.length - 1);
  const [sort, order] = useState<"cpu" | "memoryMb">("cpu");
  const [mode, toggle] = useState(0);
  const fields: Metric[][] = [
    ["cpu", "availableGb"],
    ["rx", "tx"],
  ];
  if (!hosts.length)
    return (
      <div className="empty">没有客户端样本，请选择主机或上传探针采样。</div>
    );
  const h = hosts[idx];
  const points = hosts.map((s) => ({
    ...s,
    error: null,
    active: 0,
    blocked: 0,
    slow: 0,
    longest: 0,
  }));
  const list = [...h.processes].sort((a, b) => b[sort] - a[sort]);
  return (
    <>
      <div className="panel-head wrap">
        <div className="tabs">
          {["CPU 与内存", "网络收发"].map((t, i) => (
            <button
              key={t}
              className={mode === i ? "on" : ""}
              onClick={() => toggle(i)}
            >
              {t}
            </button>
          ))}
        </div>
        <span className="muted">
          {h.hostId} · {hosts.length} 次采样
        </span>
      </div>
      <Trend
        fields={fields[mode]}
        points={points}
        cursor={h.at}
        select={(at) => choose(hosts.findIndex((s) => s.at === at))}
      />
      <div className="player wrap">
        <b>{stamp(h.at)}</b>
        <input
          aria-label="客户端采样时间"
          type="range"
          min={0}
          max={hosts.length - 1}
          value={idx}
          onChange={(e) => choose(+e.target.value)}
        />
        <span>间隔 {fixed(h.interval)} s</span>
      </div>
      <div className="bg-slate-50 px-5 py-4 text-sm leading-7">
        CPU {fixed(h.cpu)}%　可用 / 总内存 {fixed(h.availableGb)} /{" "}
        {fixed(h.totalGb)} GB　磁盘延迟 {fixed(h.diskMs)} ms
        <br />
        接收 {fixed(h.rx)} Mbps　发送 {fixed(h.tx)} Mbps
      </div>
      <div className="panel-head">
        <h3>进程明细</h3>
        <div className="tabs">
          <button
            className={sort === "cpu" ? "on" : ""}
            onClick={() => order("cpu")}
          >
            按 CPU
          </button>
          <button
            className={sort === "memoryMb" ? "on" : ""}
            onClick={() => order("memoryMb")}
          >
            按内存
          </button>
        </div>
      </div>
      <ValueTable
        key={idx + "-" + sort}
        head={[
          "进程",
          "PID",
          "CPU %",
          "内存 MB",
          "区间读 KB",
          "区间写 KB",
          "启动时间",
        ]}
        rows={list.map((p) => [
          p.name,
          p.pid,
          fixed(p.cpu),
          fixed(p.memoryMb),
          p.readBytes == null ? "—" : fixed(p.readBytes / 1024),
          p.writtenBytes == null ? "—" : fixed(p.writtenBytes / 1024),
          p.startedAt ? stamp(p.startedAt) : "—",
        ])}
      />
      <div className="panel-head">
        <h3>网卡明细</h3>
      </div>
      <ValueTable
        head={["网卡", "接收 Mbps", "发送 Mbps"]}
        rows={h.networks.map((n) => [n.name, fixed(n.rx), fixed(n.tx)])}
      />
    </>
  );
}
export default function EvidenceTable({ report }: { report: Report }) {
  const { slow, hosts, logs, groups } = report.result;
  const cached = groups.filter(g => g.cache);
  const [tab, select] = useState(slow.length ? 0 : cached.length ? 4 : groups.length ? 3 : logs.length ? 1 : hosts.length ? 2 : 0);
  const tabs = ["长 SQL", "日志明细", "客户端与进程", "SQL 合并", "已完成 SQL"];
  const counts = [slow.length, logs.length, hosts.length, groups.length, cached.length];
  return (
    <section className="panel">
      <div className="evidence-tabs">
        {(cached.length ? [0, 4, 3, 1, 2] : [0, 3, 1, 2]).map(i => (
          <button
            key={i}
            className={tab === i ? "active" : ""}
            onClick={() => select(i)}
          >
            {tabs[i]} <span>{counts[i]}</span>
          </button>
        ))}
      </div>
      {tab === 4 && (
        <>
          <p className="px-5 py-3 muted">
            按数据库和缓存文本合并，按峰值耗时排序。缓存累计次数不代表区间执行数，已完成语句不计入活动请求。
          </p>
          <ValueTable
            key="completed"
            head={["数据库", "缓存 SQL", "峰值耗时 ms", "上次耗时 ms", "上次开始", "CPU ms", "逻辑读", "缓存累计次数", "读取次数"]}
            rows={cached.map(g => {
              const c = g.cache!;
              return [
                c.database,
                <div key="cache"><SqlText text={g.sql} id={g.id} />{c.truncated && <small>已截断</small>}</div>,
                c.peakMs, c.elapsedMs, stamp(c.startedAt), c.cpuMs, c.logicalReads, g.executions, g.samples,
              ];
            })}
          />
        </>
      )}
      {tab === 0 && (
        <>
          <p className="px-5 py-3 muted">
            展示达到 {report.result.filter.minSeconds} 秒的活动请求和导入日志。同次执行的连续采样合并展示。
            {cached.length > 0 && <button className="link" onClick={() => select(4)}>查看已完成 SQL（{cached.length} 组）</button>}
          </p>
          <ValueTable
            key="sql"
            head={[
              "峰值耗时 (s)",
              "会话",
              "SQL 原文",
              "缓存执行次数",
              "单核 CPU 峰值 %",
              "内存峰值 MB",
              "首次达标",
              "最后观测",
              "采样",
              "等待类型",
              "阻塞源",
              "SQL_ID 或指纹",
              "来源",
              "程序",
              "CPU 累计 (ms)",
              "逻辑读累计",
              "最长等待 (s)",
            ]}
            rows={slow.map((s) => [
              (s.durationMs / 1000).toFixed(3),
              s.sid,
              <SqlText
                key="sql"
                text={s.sql}
                id={(s.original ? "" : "仅摘要-") + (s.sqlId || s.fingerprint)}
              />,
              s.executions,
              s.peakCpu,
              s.peakMemoryMb,
              stamp(s.first),
              stamp(s.last),
              s.samples,
              s.wait,
              s.blocker || "—",
              s.sqlId || s.fingerprint,
              s.source,
              s.program,
              s.cpuMs,
              s.logicalReads,
              s.waitSeconds,
            ])}
          />
        </>
      )}
      {tab === 1 && (
        <ValueTable
          key="log"
          head={[
            "采样时间",
            "级别",
            "来源",
            "消息",
            "耗时 ms",
            "指纹",
            "SQL 原文",
            "原始行",
          ]}
          rows={logs.map((l) => [
            stamp(l.at),
            l.level,
            l.source,
            <SqlText key="message" text={l.message} id={"message-" + l.at} />,
            l.durationMs,
            l.fingerprint,
            <SqlText key="sql" text={l.sql} id={l.fingerprint ?? "SQL"} />,
            <SqlText key="raw" text={l.raw} id={"log-" + l.at} />,
          ])}
        />
      )}
      {tab === 2 && <ProcessPanel hosts={hosts} />}
      {tab === 3 && (
        <>
          <p className="px-5 py-3 muted">
            同来源按 SQL_ID
            或指纹合并。计划缓存单独分组，次数取末次累计值，无法推断区间执行数。上传日志单独按条计数。
          </p>
          <ValueTable
            key="groups"
            head={[
              "SQL_ID 或指纹",
              "SQL 原文",
              "缓存执行次数",
              "可识别执行",
              "最长观测秒",
              "均耗 ms",
              "单核 CPU 峰值 %",
              "内存峰值 MB",
              "样本或日志条数",
              "受阻样本",
              "程序",
              "来源",
            ]}
            rows={groups.map((g) => [
              g.id,
              <SqlText
                key="text"
                text={g.sql}
                id={(g.cache?.truncated ? "缓存已截断-" : g.original ? "" : "仅摘要-") + g.id}
              />,
              g.executions,
              g.cache ? "—" : g.observed,
              g.cache ? g.cache.peakMs / 1000 : g.maxSeconds,
              fixed(g.avgMs),
              g.peakCpu,
              g.peakMemoryMb,
              g.samples,
              g.cache ? "—" : g.blocked,
              g.programs.join(" / "),
              g.source,
            ])}
          />
        </>
      )}
    </section>
  );
}
