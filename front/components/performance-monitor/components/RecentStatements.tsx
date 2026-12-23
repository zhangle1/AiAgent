import { useState } from "react";
import { type CompletedSql, type Frame, time, stamp } from "@/lib/performance-monitor-api";
import { Modal } from "./Account";
import { SqlBody } from "./SqlText";

export function RecentStatements({ recent, database, keyword, compact, diagnose }: {
  diagnose?: (database: string) => void;
  recent: NonNullable<Frame["recentSql"]>;
  database: string;
  keyword: string;
  compact: boolean;
}) {
  const [selected, inspect] = useState<CompletedSql>();
  const term = keyword.trim().toLowerCase();
  const rows = recent.rows.filter(row => (!database || row.database === database) &&
    (!term || (row.database + " " + row.sql).toLowerCase().includes(term)));
  return (
    <section aria-label="最近已完成 SQL" className="border-t border-slate-100">
      <div className="panel-head wrap">
        <div className="row">
          <h2>最近已完成 SQL</h2>
          <span className="count">{rows.length} 条</span>
        </div>
        <div className="row wrap">
          <span className="muted text-xs">计划缓存 · {time(recent.at)} 读取</span>
          {diagnose && <button className="link" onClick={()=>diagnose(database)}>查看慢 SQL 与执行计划 →</button>}
        </div>
      </div>
      {recent.warning ? (
        <p className="warning px-5 pb-4">{recent.warning}</p>
      ) : rows.length ? (
        <>
          <div className="scroller">
            <table className="recent-statements">
              <thead><tr>
                <th>上次开始</th><th>缓存 SQL</th><th>数据库</th><th>上次耗时 ms</th>
                <th>CPU ms</th><th>逻辑读</th><th>缓存累计次数</th>
              </tr></thead>
              <tbody>
                {rows.slice(0, compact ? 5 : 20).map((row, index) => (
                  <tr key={index}>
                    <td>{time(row.startedAt)}</td>
                    <td>
                      <button className="cached-query" onClick={() => inspect(row)}>{row.sql}</button>
                      {row.truncated && <small>已截断</small>}
                    </td>
                    <td>{row.database}</td>
                    <td>{row.elapsedMs.toLocaleString("zh-CN")}</td>
                    <td>{row.cpuMs.toLocaleString("zh-CN")}</td>
                    <td>{row.logicalReads.toLocaleString("zh-CN")}</td>
                    <td>{row.executions.toLocaleString("zh-CN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted px-5 py-3 text-xs">
            读取前 60 秒内启动且已完成的缓存语句，最多展示 {compact ? 5 : 20} 条。次数为计划缓存累计值，不计入活动请求。
          </p>
        </>
      ) : (
        <p className="muted px-5 pb-4">
          {term || database ? "缓存中没有符合筛选条件的语句。" :
            "最近 60 秒未找到所选库的已完成语句。请确认应用连接的数据库，未缓存或已淘汰的语句无法显示。"}
        </p>
      )}
      {selected && (
        <Modal title="已完成 SQL · 计划缓存" close={() => inspect(undefined)} large>
          <div className="p-5">
            <p className="mb-3">{selected.database} · 上次开始 {stamp(selected.startedAt)} · 耗时 {selected.elapsedMs} ms</p>
            {selected.truncated && <p className="warning">仅保留前 2048 个字符。</p>}
            <SqlBody id={"cached-" + selected.startedAt} text={selected.sql} />
          </div>
        </Modal>
      )}
    </section>
  );
}
