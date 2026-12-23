import { PrepareReportButton } from "../ReportHandoff";
import { sqlMarkdown } from "@/lib/performance-monitor-report";
import { exportLive, mergeRows, sqlLabel } from "../lib/workbook";
import { exportAnalysis } from "../lib/workbook";
import { evidenceMarkdown, exportEvidence, type Report } from "../lib/diagnostics";
import ExcelButton from "./ExcelButton";
import { SqlBody } from "./SqlText";
import { RecentStatements } from "./RecentStatements";
import { Host } from "@/lib/performance-monitor-api";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Search,
  X,
  Download,
} from "lucide-react";
import { useState, useEffect, useRef } from "react";
import {
  Row,
  Frame,
  Target,
  api,
  DataSet,
  query,
  stamp,
  fixed,
} from "@/lib/performance-monitor-api";

function blocker(row: Row) {
  if (row.blocker > 0)
    return (
      (row.remoteInstance ? "实例 " + row.remoteInstance + " / " : "") +
      row.blocker
    );
  const codes: Record<number, string> = {
    [-2]: "孤立分布式事务",
    [-3]: "延迟恢复事务",
    [-4]: "闩锁所有者未知",
    [-5]: "异步等待",
  };
  return codes[row.blocker] || "—";
}
function status(row: Row) {
  if (row.idle) return ["空闲", "gray"];
  if (row.blocker > 0) return ["阻塞中", "red"];
  if (row.wait) return ["等待中", "orange"];
  return ["执行中", "green"];
}
export type Selection = { row: Row; at: number };
export function Requests({
  frame,
  minutes,
  host,
  target,
  more,
  diagnose,
  inspect,
}: {
  frame: Frame;
  minutes: number;
  host?: Host | null;
  target: Target;
  more?: () => void;
  diagnose?: (database: string) => void;
  inspect: (s: Selection) => void;
}) {
  const [filter, setFilter] = useState("全部");
  const [database, selectDatabase] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(0);
  const [merged, merge] = useState(false);
  const [packing, pack] = useState(false);
  const [format, chooseFormat] = useState("zip");
  const range = {
      targetId: target.id,
      hostId: target.hostId,
      source: "",
      from: frame.at - minutes * 60,
      to: frame.at,
      minSeconds: target.warn,
  };
  async function downloadWindow() {
    pack(true);
    try {
      if (format === "xlsx")
        await exportAnalysis(
          (await api<Report>("diagnostics/query", "POST", range)).result,
        );
      else await exportEvidence(range, format === "zip" ? "zip" : "md");
    } catch (e) {
      alert((e as Error).message);
    } finally {
      pack(false);
    }
  }
  const [sort, order] = useState("priority");
  const list = frame.rows
    .filter((r) => {
      if (database && r.database !== database) return false;
      if (filter === "被阻塞" && r.blocker <= 0) return false;
      if (filter === "长请求" && (r.seconds ?? 0) < target.warn) return false;
      return [
        r.sid,
        r.program,
        r.sql,
        r.wait,
        r.fingerprint,
        r.sqlId ?? "",
        r.machine,
        r.username,
        r.database,
        r.previousSql,
        r.previousId,
      ]
        .join(" ")
        .toLowerCase()
        .includes(keyword.trim().toLowerCase());
    })
    .sort(
      (a, b) =>
        Number(b.blocker > 0) - Number(a.blocker > 0) ||
        (b.seconds ?? -1) - (a.seconds ?? -1),
    );
  const groups = merged
    ? mergeRows(list)
    : list.map((row) => ({
        row,
        members: [row],
        seconds: row.seconds,
        cpu: row.cpuPercent ?? null,
        memory: row.memoryMb ?? null,
        blocked: row.blocker > 0 ? 1 : 0,
      }));
  const scores = (g: (typeof groups)[number]) =>
    sort === "executions"
      ? g.row.executions
      : sort === "cpu"
        ? g.cpu
        : sort === "memory"
          ? g.memory
          : sort === "average"
            ? g.row.averageMs
            : g.seconds;
  if (sort !== "priority")
    groups.sort((a, b) => (scores(b) ?? -1) - (scores(a) ?? -1));
  const total = host?.totalGb ?? frame.hostTotalGb,
    free = host?.availableGb ?? frame.hostFreeGb;
  const memory = total && free != null ? ((total - free) / total) * 100 : null;
  const hostCpu = host?.cpu ?? frame.hostCpu;
  const size = more ? 5 : 12;
  const last = Math.max(0, Math.ceil(groups.length / size) - 1),
    current = Math.min(page, last);
  return (
    <section className="panel table-panel">
      <div className="panel-head wrap">
        <div className="row">
          <h2>实时 SQL</h2>
          <span className="count">
            {merged ? groups.length + " 组" : list.length + " 条"}
          </span>
        </div>
        <div className="row wrap">
          {!more && !!target.databases?.length && (
            <select className="button max-w-48" aria-label="筛选数据库" value={database}
              onChange={e => { selectDatabase(e.target.value); setPage(0); }}>
              <option value="">全部数据库</option>
              {target.databases.map(name => <option key={name}>{name}</option>)}
            </select>
          )}
          {!more && (
            <label className="search">
              <Search size={15} />
              <input
                placeholder="搜索会话、语句、程序"
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(0);
                }}
              />
            </label>
          )}
          <div className="tabs">
            {["全部", "长请求", "被阻塞"].map((f) => (
              <button
                key={f}
                className={filter === f ? "on" : ""}
                onClick={() => {
                  setFilter(f);
                  setPage(0);
                }}
              >
                {f}
              </button>
            ))}
          </div>
          {!more && (
            <>
              <button
                className={
                  "button " + (merged ? "text-blue-700 bg-blue-50" : "")
                }
                aria-pressed={merged}
                onClick={() => {
                  merge(!merged);
                  setPage(0);
                }}
              >
                {merged ? "展开会话" : "合并相同 SQL"}
              </button>
              <ExcelButton
                disabled={!list.length}
                run={() =>
                  exportLive(
                    groups.flatMap((g) => g.members),
                    frame,
                    target,
                    host,
                  )
                }
              />
            </>
          )}
          {more && (
            <button className="link" onClick={more}>
              查看全部 <ArrowRight size={15} />
            </button>
          )}
        </div>
      </div>
      {!more && (
        <>
          <div className="sql-facts">
            {[
              ["主机 CPU", hostCpu == null ? "—" : fixed(hostCpu) + "%"],
              [
                memory == null && frame.oracleAllocatedGb != null
                  ? "Oracle 分配 / 主机总量"
                  : "主机内存",
                memory == null
                  ? frame.oracleAllocatedGb != null
                    ? fixed(frame.oracleAllocatedGb) +
                      " / " +
                      fixed(total) +
                      " GB"
                    : total
                      ? fixed(total) + " GB 总量"
                      : "—"
                  : fixed(memory) + "%",
              ],
              [
                "当前最大内存",
                list.some((r) => r.memoryMb != null)
                  ? fixed(Math.max(...list.map((r) => r.memoryMb ?? 0))) + " MB"
                  : "—",
              ],
              [
                "最长运行",
                list.some((r) => r.seconds != null)
                  ? Math.max(...list.map((r) => r.seconds ?? 0)) + " 秒"
                  : "—",
              ],
              [
                "长请求 / 阻塞",
                list.filter((r) => (r.seconds ?? 0) >= target.warn).length +
                  " / " +
                  list.filter((r) => r.blocker > 0).length,
              ],
            ].map(([label, value]) => (
              <div key={label}>
                <span>{label}</span>
                <b>{value}</b>
              </div>
            ))}
          </div>
          <div className="row wrap justify-between px-5 py-3">
            <select
              className="button"
              aria-label="SQL 排序"
              value={sort}
              onChange={(e) => {
                order(e.target.value);
                setPage(0);
              }}
            >
              {Object.entries({
                priority: "阻塞优先",
                executions: "执行次数从高到低",
                seconds: "运行时长从长到短",
                cpu: "CPU 从高到低",
                memory: "内存从高到低",
                average: "平均耗时从长到短",
              }).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <span className="muted">
              次数与均耗为缓存累计值，CPU 按单核计算。
              {merged ? "合并后显示组内最大值。" : ""}
              上方 Excel 导出当前筛选的所有页。
            </span>
            <div className="row wrap">
              <PrepareReportButton mode="both" load={signal => evidenceMarkdown(range, signal)} />
              <select
                className="button"
                aria-label="时段导出格式"
                value={format}
                onChange={(e) => chooseFormat(e.target.value)}
              >
                <option value="zip">完整日志包 ZIP</option>
                <option value="xlsx">汇总与明细 Excel</option>
                <option value="md">排查报告 Markdown</option>
              </select>
              <button
                className="button"
                disabled={packing}
                onClick={downloadWindow}
                title="以当前采样为截止时间，包含本实例全部会话和绑定主机，忽略表格筛选"
              >
                <Download size={15} />
                {packing ? "正在导出…" : "导出 " + minutes + " 分钟全部记录"}
              </button>
            </div>
          </div>
          {frame.warning && (
            <p className="px-5 pb-3 warning">{frame.warning}</p>
          )}
        </>
      )}
      {list.length > 0 && <div className="scroller">
        <table className="sql live-requests">
          <thead>
            <tr>
              {[
                merged ? "会话数" : "会话 ID",
                "SQL 原文",
                "状态",
                "运行时长",
                "执行次数",
                "均耗 ms",
                "CPU %",
                target.engine === "Oracle" ? "PGA MB" : "内存 MB",
                "等待类型",
                "阻塞源",
                ...(target.engine === "SQL Server" ? ["数据库"] : []),
                "来源程序",
                "客户端",
                "账号",
                "",
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups
              .slice(current * size, (current + 1) * size)
              .map(({ row: r, members, seconds, cpu, memory, blocked }, i) => {
                const [label, tone] = status(r);
                return (
                  <tr
                    key={r.key + i}
                    onClick={() => inspect({ row: r, at: frame.at })}
                  >
                    <td className="sid">
                      {merged ? (
                        <button
                          className="link"
                          title={members.map((m) => m.sid).join(", ")}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (r.fingerprint !== "—") setKeyword(sqlLabel(r));
                            if (r.database) selectDatabase(r.database);
                            merge(false);
                            setPage(0);
                          }}
                        >
                          {new Set(members.map((m) => m.sid)).size} 个
                        </button>
                      ) : (
                        r.sid
                      )}
                    </td>
                    <td className="mono">
                      <div className="statement">{r.sql}</div>
                      <small>
                        {r.original
                          ? ""
                          : r.idle
                            ? ""
                            : r.sqlId && !r.original
                              ? "原文未保存 · "
                              : ""}
                        {sqlLabel(r)}
                        {!r.sqlId && r.previousId
                          ? " · 上一条 " + r.previousId
                          : ""}
                      </small>
                    </td>
                    <td>
                      <span className={"tag " + (blocked ? "red" : tone)}>
                        <i />
                        {merged
                          ? blocked
                            ? blocked + " 受阻"
                            : members.length + " 请求"
                          : label}
                      </span>
                    </td>
                    <td
                      className={
                        (seconds ?? 0) >= target.critical
                          ? "critical"
                          : (seconds ?? 0) >= target.warn
                            ? "warning"
                            : ""
                      }
                    >
                      {seconds == null ? "—" : seconds + " s"}
                    </td>
                    <td>{r.executions?.toLocaleString("zh-CN") ?? "—"}</td>
                    <td>{fixed(r.averageMs)}</td>
                    <td className={(cpu ?? 0) > 85 ? "warning" : ""}>
                      {cpu == null ? "—" : fixed(cpu) + "%"}
                    </td>
                    <td>{fixed(memory)}</td>
                    <td className="mono">{r.wait || "—"}</td>
                    <td className={r.blocker > 0 ? "critical" : ""}>
                      {blocker(r)}
                    </td>
                    {target.engine === "SQL Server" && <td>{r.database || "—"}</td>}
                    <td>{r.program || "—"}</td>
                    <td>{r.machine || "—"}</td>
                    <td>{r.username || "—"}</td>
                    <td>
                      <button aria-label={"会话 " + r.sid + " 详情"}>
                        <ChevronRight size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>}
      {!list.length && (
        <p className="px-5 py-3 text-sm text-slate-600">
          {frame.error || (frame.rows.length || filter !== "全部" || keyword || database
            ? "本次采样没有符合筛选条件的会话。"
            : "本次采样没有正在执行的请求。短 SQL 可能在两次采样之间执行完毕。")}
        </p>
      )}
      {!more && list.length > 0 && (
        <div className="pages">
          共 {groups.length} 条
          <button
            className="button"
            disabled={!current}
            onClick={() => setPage(current - 1)}
            aria-label="上一页"
          >
            <ChevronLeft size={14} />
          </button>
          {current + 1} / {last + 1}
          <button
            className="button"
            disabled={current === last}
            onClick={() => setPage(current + 1)}
            aria-label="下一页"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
      {frame.recentSql && filter === "全部" && (
        <RecentStatements diagnose={diagnose} recent={frame.recentSql} database={database} keyword={keyword} compact={!!more} />
      )}
    </section>
  );
}

export function Detail({
  selection,
  target,
  close,
}: {
  selection: Selection;
  target: Target;
  close: () => void;
}) {
  const { row, at } = selection;
  const [samples, setSamples] = useState<
    { at: number; row: Row; cpu?: number | null }[]
  >([]);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    let ignore = false;
    async function load() {
      if (!row.reliable) return;
      const history = await api<DataSet>(query(target.id, 1, at));
      const entries = await Promise.all(
        history.points
          .slice(-7)
          .reverse()
          .map(async (p) => {
            const data =
              p.at === at
                ? history
                : await api<DataSet>(query(target.id, 1, p.at));
            return {
              at: p.at,
              row: data.frame?.rows.find(
                (r) => r.key === row.key && r.reliable,
              ),
              cpu: p.cpu,
            };
          }),
      );
      if (!ignore) setSamples(entries.filter((e) => e.row) as typeof samples);
    }
    load().catch(() => setSamples([]));
    return () => {
      ignore = true;
    };
  }, [row, at, target.id]);
  const previous = samples[1]?.row;
  function delta(key: "cpu" | "reads") {
    const v = row[key],
      old = previous?.[key];
    return v == null || old == null || v < old ? "—" : v - old;
  }
  return (
    <dialog ref={ref} onCancel={close} className="drawer">
      <div className="panel-head">
        <h2>会话 {row.sid} 详情</h2>
        <button aria-label="关闭" onClick={close}>
          <X size={20} />
        </button>
      </div>
      <div className="p-6 space-y-5">
        <p className="muted">
          {target.name}　{stamp(at)}
        </p>
        <div>
          <SqlBody text={row.sql} id={sqlLabel(row)} />
          {row.original && row.sql && <PrepareReportButton load={() => sqlMarkdown(sqlLabel(row), row.sql)} />}
          {!row.original && (
            <p className="muted">
              此样本未取得原文。旧版已替换的字段无法从摘要恢复。
            </p>
          )}
          {row.previousSql && (
            <details>
              <summary>上一条 SQL（仅作上下文）</summary>
              <SqlBody
                text={row.previousSql}
                id={row.previousId ?? "previous"}
              />
            </details>
          )}
        </div>
        <dl>
          {Object.entries({
            "SQL 指纹": row.fingerprint,
            ...(row.sqlId ? { "Oracle SQL_ID": row.sqlId } : {}),
            ...(row.database ? { 数据库: row.database } : {}),
            来源程序: row.program,
            客户端: row.machine,
            账号: row.username,
            缓存执行次数: row.executions,
            "缓存平均耗时 ms": fixed(row.averageMs),
            "缓存 SQL CPU ms": fixed(row.sqlCpuMs),
            "单核 CPU 占用":
              row.cpuPercent == null ? "—" : fixed(row.cpuPercent) + "%",
            [target.engine === "Oracle" ? "进程 PGA MB" : "会话内存 MB"]: fixed(
              row.memoryMb,
            ),
            状态: status(row)[0],
            执行时长: row.seconds == null ? "未知" : row.seconds + " s",
            等待类型: row.wait,
            当前等待: row.wait ? row.waitSeconds + " s" : "—",
            阻塞源: blocker(row),
            未提交事务: row.transaction ? "有" : "未观测到",
            [target.engine === "Oracle"
              ? "会话 CPU 增量 (ms)"
              : "请求 CPU 增量 (ms)"]: delta("cpu"),
            逻辑读增量: delta("reads"),
          }).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v ?? "—"}</dd>
            </div>
          ))}
        </dl>
        <h3>同次执行的最近采样</h3>
        {samples.length ? (
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>采样时间</th>
                  <th>执行 (s)</th>
                  <th>等待 (s)</th>
                  <th>主机 CPU</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((s) => (
                  <tr key={s.at}>
                    <td>{stamp(s.at).split(" ").pop()}</td>
                    <td>{s.row.seconds ?? "—"}</td>
                    <td>{s.row.waitSeconds}</td>
                    <td>{s.cpu == null ? "—" : fixed(s.cpu) + "%"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">
            {row.reliable ? "暂无历史数据" : "执行标识缺失，无法跨快照比较"}
          </p>
        )}
        <p className="muted">
          增量取相邻观测之差。SQL Server 时长为请求级，Oracle
          缺少执行开始时间时显示未知。
        </p>
      </div>
    </dialog>
  );
}
