import { useEffect, useRef, useState } from "react";
import {
  UploadCloud,
  Database,
  Download,
  Search,
  FileSpreadsheet,
} from "lucide-react";
import { Target, api, stamp, targetLabel } from "@/lib/performance-monitor-api";
import {
  Filter,
  Report,
  Sources,
  Upload,
  localTime,
  exportEvidence,
  evidenceMarkdown,
} from "../../lib/diagnostics";
import { PrepareReportButton } from "../../ReportHandoff";
import UploadDialog from "./UploadDialog";
import Assistant from "./Assistant";
import EvidenceTable from "./EvidenceTable";
import ExcelButton from "../ExcelButton";
import { exportAnalysis } from "../../lib/workbook";

export default function Workbench({
  admin,
  hourStart,
  target,
  targets,
  end,
  minutes,
}: {
  admin: boolean;
  hourStart?: number;
  target?: Target;
  targets: Target[];
  end?: number;
  minutes: number;
}) {
  const [sources, setSources] = useState<Sources>();
  const [upload, show] = useState(false);
  const until = end || Math.floor(Date.now() / 1000);
  const [f, change] = useState<Filter>({
    targetId: target?.id || "",
    hostId: target?.hostId || "",
    source: "",
    from: hourStart ?? until - minutes * 60,
    to: hourStart ? hourStart + 3599 : until,
    minSeconds: target?.warn || 30,
  });
  const [report, setReport] = useState<Report>();
  const [question, setQuestion] = useState("这个时段最慢的 SQL 和资源峰值有关吗？请按证据给出排查顺序，只分析记录，不执行 SQL。");
  const [message, notify] = useState("");
  const [error, fail] = useState("");
  const [busy, loading] = useState(false);
  const sequence = useRef(0);
  function patch(changes: Partial<Filter>) {
    sequence.current++;
    change({ ...f, ...changes });
    setReport(undefined);
    notify("");
    fail("");
    loading(false);
  }
  async function load(filter: Filter) {
    const n = ++sequence.current;
    loading(true);
    fail("");
    setReport(undefined);
    try {
      const options = await api<Sources>("diagnostics/sources");
      if (n !== sequence.current) return;
      setSources(options);
      if (!filter.targetId && !filter.hostId && !filter.source) return;
      const result = await api<Report>("diagnostics/query", "POST", filter);
      if (n === sequence.current) setReport(result);
    } catch (e) {
      if (n === sequence.current) fail((e as Error).message);
    } finally {
      if (n === sequence.current) loading(false);
    }
  }
  useEffect(() => {
    void load(f);
    return () => {
      sequence.current++;
    };
  }, []);
  function imported(info: Upload, kind: string) {
    show(false);
    const draft = {
      ...f,
      targetId: f.targetId === "demo" ? "" : f.targetId,
      source: kind === "host" ? f.source : info.source,
      hostId:
        kind === "host"
          ? info.source
          : f.hostId === "demo-host"
            ? ""
            : f.hostId,
      from: Math.max(info.first, info.last - 86400),
      to: info.last,
    };
    change(draft);
    notify(
      "已导入 " +
        info.added +
        " 条，跳过重复 " +
        info.duplicates +
        " 条。" +
        (draft.from > info.first ? "当前展示文件最后 24 小时。" : ""),
    );
    void load(draft);
  }
  function chooseTarget(id: string) {
    const item = targets.find((t) => t.id === id);
    patch({
      targetId: id,
      hostId: item?.hostId || "",
      source: id === "demo" ? "" : f.source,
      minSeconds: item?.warn || 30,
    });
  }
  const hosts = sources?.hosts ?? [];
  const hostIds = Array.from(
    new Set([
      ...hosts.map((h) => h.id),
      ...targets.map((t) => t.hostId).filter((v) => v && v !== "demo-host"),
    ]),
  );
  const result = report?.result;
  const completed = result?.groups.filter(g => g.cache).length ?? 0;
  return (
    <>
      <section className="panel range-form">
        <div className="panel-head wrap">
          <div className="row">
            <Database size={16} />
            <b>诊断范围</b>
            <span className="muted">
              主库 · {sources?.provider ?? "连接中"}
            </span>
          </div>
          {admin && (
            <button className="button primary" onClick={() => show(true)}>
              <UploadCloud size={16} />
              上传日志
            </button>
          )}
        </div>
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            void load(f);
          }}
        >
          <label>
            数据库实例
            <select
              value={f.targetId}
              onChange={(e) => chooseTarget(e.target.value)}
            >
              <option value="">不关联数据库</option>
              {targets.map((t) => (
                <option value={t.id} key={t.id}>
                  {targetLabel(t)}
                  {t.id === "demo" ? "（演示）" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            日志来源
            <select
              value={f.source}
              onChange={(e) => {
                const source = e.target.value;
                patch({
                  source,
                  ...(f.targetId === "demo" && source
                    ? { targetId: "", hostId: "" }
                    : {}),
                });
              }}
            >
              <option value="">不包含上传日志</option>
              {sources?.logs.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            客户端 / 主机
            <select
              value={f.hostId}
              onChange={(e) =>
                patch({
                  hostId: e.target.value,
                  ...(f.targetId === "demo" &&
                  e.target.value &&
                  e.target.value !== "demo-host"
                    ? { targetId: "" }
                    : {}),
                })
              }
            >
              <option value="">不包含主机</option>
              {f.targetId === "demo" && (
                <option value="demo-host">demo-host</option>
              )}
              {hostIds.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </label>
          {(["from", "to"] as const).map((field, i) => (
            <label key={field}>
              {i === 0 ? "开始时间" : "结束时间"}
              <input
                required
                type="datetime-local"
                step={1}
                value={f[field] ? localTime(f[field]) : ""}
                onChange={(e) =>
                  patch({
                    [field]: Math.floor(
                      new Date(e.target.value).getTime() / 1000,
                    ),
                  })
                }
              />
            </label>
          ))}
          <label>
            长 SQL 阈值（秒）
            <input
              type="number"
              min={1}
              max={86400}
              required
              value={f.minSeconds || ""}
              onChange={(e) => patch({ minSeconds: +e.target.value })}
            />
          </label>
          <div className="col-span-full row wrap justify-between">
            <div className="row wrap">
              <span className="muted">本机时间</span>
              {[15, 60, 360, 1440].map((m) => (
                <button
                  className="link"
                  key={m}
                  type="button"
                  onClick={() => {
                    const to = Math.floor(Date.now() / 1000);
                    patch({ from: to - m * 60, to });
                  }}
                >
                  {m === 15 ? "近 15 分钟" : "近 " + m / 60 + " 小时"}
                </button>
              ))}
            </div>
            <button
              className="button primary"
              disabled={busy || !(f.source || f.hostId || f.targetId)}
            >
              <Search size={15} />
              {busy ? "查询中…" : "查询分析"}
            </button>
          </div>
        </form>
      </section>
      {message && (
        <p className="text-emerald-700" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="critical" role="alert">
          {error}
        </p>
      )}
      {report && result ? (
        <div className="workbench">
          <div className="min-w-0 space-y-4">
            <section className="panel">
              <div className="panel-head wrap">
                <h2>分析结果</h2>
                <div className="row wrap">
                  <ExcelButton run={() => exportAnalysis(result)} />
                  <PrepareReportButton mode="both" question={question} load={signal => evidenceMarkdown(result.filter, signal)} />
                  <button
                    className="button"
                    onClick={() =>
                      exportEvidence(result.filter, "md").catch((e) =>
                        fail(e.message),
                      )
                    }
                  >
                    <Download size={15} />
                    导出排查报告 MD
                  </button>
                  <button
                    className="button"
                    disabled={!result.slow.length}
                    onClick={() =>
                      exportEvidence(result.filter, "csv").catch((e) =>
                        fail(e.message),
                      )
                    }
                  >
                    <FileSpreadsheet size={15} />
                    导出长 SQL
                  </button>
                  <button
                    className="button"
                    onClick={() =>
                      exportEvidence(result.filter, "zip").catch((e) =>
                        fail(e.message),
                      )
                    }
                  >
                    <Download size={15} />
                    导出日志包
                  </button>
                </div>
              </div>
              <div className="px-5 pb-4 space-y-2">
                <p className="muted">
                  Excel
                  含合并汇总与明细。日志包另含逐次快照和原始日志，下载后请妥善保管。
                </p>
                <p className="muted">
                  {stamp(f.from)} 至 {stamp(f.to)}　{result.frames} 次数据库采样
                  · {result.failures} 次中断
                </p>
                <p>
                  {completed > 0 && <>已完成 SQL <b>{completed}</b> 组　</>}
                  长 SQL <b className={result.slow.length ? "critical" : ""}>{result.slow.length}</b>{" "}
                  条　最长达标耗时{" "}
                  <b>
                    {result.slow.length
                      ? (result.slow[0].durationMs / 1000).toFixed(2) + " s"
                      : "—"}
                  </b>
                  　阻塞峰值 <b>{result.maxBlocked}</b> 个请求
                </p>
                {!!result.cacheFailures && <p className="warning">
                  该时段有 {result.cacheFailures} 次计划缓存读取失败，已完成 SQL 可能不完整。
                </p>}
              </div>
            </section>
            <EvidenceTable report={report} />
          </div>
          <Assistant report={report} question={question} setQuestion={setQuestion} enabled={admin && !!sources?.ai} />
        </div>
      ) : (
        !error && (
          <div className="panel empty">
            {busy
              ? "正在读取时段内的采样…"
              : "选择数据库实例、已上传日志或客户端，然后点击「查询分析」。"}
          </div>
        )
      )}
      {upload && <UploadDialog done={imported} close={() => show(false)} />}
    </>
  );
}
