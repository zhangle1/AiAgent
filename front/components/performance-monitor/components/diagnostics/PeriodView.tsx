import { useEffect, useState, useRef } from "react";
import { CalendarDays, Download, Search, ArrowLeft } from "lucide-react";
import { api, Target, targetLabel } from "@/lib/performance-monitor-api";
import { usePlatformName } from "../../lib/branding";
import { PrepareReportButton } from "../../ReportHandoff";
import { save } from "../../lib/diagnostics";
import css from "./period.module.css";
import ExcelButton from "../ExcelButton";
import SqlText from "../SqlText";
import { workbook, type Sheet } from "../../lib/workbook";

type Grain = "day" | "month" | "year";
type Query = {
  targetId: string;
  source: "platform" | "awr";
  period: Grain;
  date: string;
  startHour: number;
  endHour: number;
};
type Cost = {
  sqlId: string;
  cpu: number;
  elapsed: number;
  executions: number;
  reads: number;
  plans: number;
  share: number | null;
  category: string;
  avgMs: number | null;
  cpuMs: number | null;
  avgReads: number | null;
};
type Run = {
  program: string | null;
  pgaMb: number | null;
  sqlId: string;
  instance: number;
  sid: number;
  started: string;
  last: string;
  seconds: number;
  samples: number;
  cpu: number;
  waits: number;
  dbLink: number;
  event: string;
  blocker: number | null;
  category: string;
};
type Bucket = {
  label: string;
  hours: number;
  covered: number;
  samples: number;
  gaps: number;
  active: number | null;
  slow: number | null;
  blocked: number | null;
  blockedSamples: number | null;
  mainBlock: string | null;
  ioSamples: number | null;
  linkSamples: number | null;
  longest: number | null;
  hostAvg: number | null;
  hostPeak: number | null;
  sqlCpu: number | null;
  elapsed: number | null;
  top: Cost[];
  runs: Run[];
  windows: string[];
};
type Result = {
  texts: Record<string, string>;
  filter: Query;
  name: string;
  warn: number;
  from: string;
  to: string;
  notes: string[];
  buckets: Bucket[];
  longestRuns: Run[];
  ranks: { name: string; rows: Cost[] }[];
  markdown: string;
};
const number = (v: number | null) =>
  v == null ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: 3 });
const today = () => new Date(Date.now() + 28800000).toISOString().slice(0, 10);
const hour = (n: number) => String(n).padStart(2, "0") + ":00";
const lengths = { day: 10, month: 7, year: 4 };
const dayRange = { startHour: 0, endHour: 24 };
function periodBook(d: Result) {
  const awr = d.filter.source === "awr";
  const sheets: Sheet[] = [
    awr
      ? {
          name: "时段汇总",
          columns: [
            "时段起点 UTC+8",
            "主机 CPU 均值 %",
            "CPU 峰值 %",
            "SQL CPU 秒",
            "累计耗时秒",
            "阻塞样本",
            "用户 I/O 样本",
            "跨库样本",
            "主要阻塞组合",
            "有效小时",
            "总小时",
            "CPU 前三 SQL_ID",
          ],
          rows: d.buckets.map((b) => [
            b.label,
            b.hostAvg,
            b.hostPeak,
            b.sqlCpu,
            b.elapsed,
            b.blockedSamples,
            b.ioSamples,
            b.linkSamples,
            b.mainBlock,
            b.covered,
            b.hours,
            b.top.map((t) => t.sqlId).join(" / "),
          ]),
        }
      : {
          name: "时段汇总",
          columns: [
            "时间 UTC+8",
            "长请求峰值",
            "阻塞峰值",
            "最长等待秒",
            "活动峰值",
            "成功",
            "失败",
            "覆盖分钟",
            "总分钟",
          ],
          rows: d.buckets.map((b) => [
            b.label,
            b.slow,
            b.blocked,
            b.longest,
            b.active,
            b.samples,
            b.gaps,
            b.covered,
            b.hours * 60,
          ]),
        },
  ];
  if (awr) {
    const sql = new Map<string, Cost>();
    for (const rank of d.ranks)
      for (const item of rank.rows) sql.set(item.sqlId, item);
    const all = [...sql.values()];
    sheets.push({
      name: "SQL 合并",
      columns: [
        "SQL_ID",
        "SQL 原文",
        "执行次数",
        "累计耗时秒",
        "平均耗时 ms",
        "CPU 秒",
        "SQL CPU 占比 %",
        "平均 CPU ms",
        "逻辑读",
        "平均逻辑读",
        "计划数",
        "来源",
        ...d.ranks.map((r) => r.name + "排名"),
      ],
      rows: all.map((s) => [
        s.sqlId,
        d.texts[s.sqlId],
        s.executions,
        s.elapsed,
        s.avgMs,
        s.cpu,
        s.share,
        s.cpuMs,
        s.reads,
        s.avgReads,
        s.plans,
        s.category,
        ...d.ranks.map(
          (r) => r.rows.findIndex((x) => x.sqlId === s.sqlId) + 1 || null,
        ),
      ]),
    });
    for (const [name, runs] of [
      ["区间长执行", d.longestRuns],
      ["逐小时长执行", d.buckets.flatMap((b) => b.runs)],
    ] as const)
      if (runs.length)
        sheets.push({
          name,
          columns: [
            "SQL_ID",
            "SQL 原文",
            "观测秒",
            "PGA 峰值 MB",
            "CPU 样本",
            "等待样本",
            "跨库样本",
            "执行开始时间",
            "最后观测",
            "实例",
            "会话",
            "程序",
            "末次事件",
            "阻塞源",
          ],
          rows: runs.map((r) => [
            r.sqlId,
            d.texts[r.sqlId],
            r.seconds,
            r.pgaMb,
            r.cpu,
            r.waits,
            r.dbLink,
            r.started,
            r.last,
            r.instance,
            r.sid,
            r.program,
            r.event,
            r.blocker,
          ]),
        });
  }
  sheets.push({
    name: "统计说明",
    columns: ["来源和范围"],
    rows: [
      [d.name + " · " + d.filter.source + " · " + d.from + " 至 " + d.to],
      ...d.notes.map((n) => [n]),
    ],
  });
  return workbook(
    d.name +
      "-" +
      d.filter.source +
      "-" +
      d.filter.date +
      "-" +
      d.filter.startHour +
      "-" +
      d.filter.endHour,
    sheets,
  );
}

export default function PeriodView({
  targets,
  current,
  openHour,
}: {
  targets: Target[];
  current: string;
  openHour: (id: string, start: number) => void;
}) {
  const platformName = usePlatformName();
  const [q, set] = useState<Query>({
    targetId: current,
    source: "platform",
    date: today(),
    period: "day",
    ...dayRange,
  });
  const [data, show] = useState<Result>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [stack, back] = useState<Result[]>([]);
  const [rank, choose] = useState(0);
  const [chart, selectChart] = useState(0);
  const [hourly, split] = useState(false);
  const [term, search] = useState("");
  const token = useRef(0);
  const oracle = targets.find((t) => t.id === q.targetId)?.engine === "Oracle";
  const awr = q.source === "awr",
    day = q.period === "day";
  function edit(values: Partial<Query>) {
    selectChart(0);
    token.current++;
    set({ ...q, ...values });
    show(undefined);
    fail("");
    back([]);
    wait(false);
  }
  async function load(filter: Query, drill = false) {
    if (!filter.targetId) return;
    if (drill && data) back([...stack, data]);
    else back([]);
    const id = ++token.current;
    set(filter);
    wait(true);
    show(undefined);
    fail("");
    choose(0);
    search("");
    try {
      const result = await api<Result>("diagnostics/period", "POST", filter);
      if (token.current === id) show(result);
    } catch (e) {
      if (token.current === id) fail((e as Error).message);
    } finally {
      if (token.current === id) wait(false);
    }
  }
  useEffect(() => {
    void load(q);
    return () => {
      token.current++;
    };
  }, []);
  function drill(b: Bucket) {
    if (!day) {
      void load(
        { ...q, date: b.label, period: q.period === "year" ? "month" : "day" },
        true,
      );
      return;
    }
    const h = Number(b.label.slice(-5, -3));
    if (!awr) {
      openHour(
        q.targetId,
        Date.parse(q.date + "T" + hour(h) + ":00+08:00") / 1000,
      );
      return;
    }
    if (data?.buckets.length === 1)
      document
        .getElementById("rankings")
        ?.scrollIntoView({ behavior: "smooth" });
    else void load({ ...q, startHour: h, endHour: h + 1 }, true);
  }
  const slots = data?.buckets ?? [];
  const runs =
    !hourly && data
      ? data.longestRuns
      : slots.flatMap((b) => b.runs).sort((a, b) => b.seconds - a.seconds);
  const rows = data?.ranks[rank]?.rows ?? [];
  const key = term.trim().toLowerCase();
  const matches = (id: string) =>
    !key || id.includes(key) || data?.texts[id]?.toLowerCase().includes(key);
  const metrics = awr
    ? [
        ["主机 CPU 峰值", "hostPeak", "%"],
        ["SQL 累计 CPU", "sqlCpu", " 秒"],
        ["SQL 累计耗时", "elapsed", " 秒"],
        ...(day
          ? [
              ["阻塞样本", "blockedSamples", " 条"],
              ["用户 I/O 等待", "ioSamples", " 条"],
              ["跨库等待", "linkSamples", " 条"],
            ]
          : []),
      ]
    : [
        ["同时阻塞峰值", "blocked", " 个"],
        ["长请求峰值", "slow", " 个"],
        ["活动请求峰值", "active", " 个"],
        ["最长阻塞等待", "longest", " 秒"],
      ];
  const selectedMetric = metrics[chart] ?? metrics[0];
  const metric = (b: Bucket) =>
    b[selectedMetric[1] as keyof Bucket] as number | null;
  const peak = slots
    .filter((b) => metric(b) != null)
    .sort((a, b) => metric(b)! - metric(a)!)[0];
  const max =
    selectedMetric[1] === "hostPeak"
      ? 100
      : Math.max(1, ...slots.map((b) => metric(b) ?? 0));
  const covered = slots.reduce((a, b) => a + b.covered, 0);
  const unit = awr ? "小时" : "分钟";
  const total = (b: Bucket) => b.hours * (awr ? 1 : 60);
  const scale = day ? "小时" : q.period === "year" ? "月" : "日";
  const drillLabel = day
    ? awr
      ? "小时排行"
      : "日志与 AI"
    : q.period === "year"
      ? "查看各日"
      : "查看小时";
  if (!targets.length)
    return <div className="panel p-5">请先在实例管理接入数据库。</div>;
  return (
    <>
      <section className="panel p-5">
        <form
          className={css.form}
          onSubmit={(e) => {
            e.preventDefault();
            void load(q);
          }}
        >
          <label>
            数据库
            <select
              className="button"
              value={q.targetId}
              onChange={(e) =>
                edit({ targetId: e.target.value, source: "platform" })
              }
            >
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {targetLabel(t)}
                </option>
              ))}
            </select>
          </label>
          <label>
            数据来源
            <select
              className="button"
              value={q.source}
              onChange={(e) =>
                edit({ source: e.target.value as Query["source"] })
              }
            >
              <option value="platform">{platformName}采样</option>
              {oracle && <option value="awr">Oracle AWR / ASH</option>}
            </select>
          </label>
          <div>
            <span>分析维度</span>
            <div className={css.segment}>
              {(["day", "month", "year"] as const).map((g, i) => (
                <button
                  type="button"
                  key={g}
                  aria-pressed={q.period === g}
                  onClick={() => {
                    const d = (q.date + today().slice(q.date.length)).slice(
                      0,
                      lengths[g],
                    );
                    edit({
                      period: g,
                      date:
                        g === "day" && q.period !== "day"
                          ? d.slice(0, 7) + "-01"
                          : d,
                      ...dayRange,
                    });
                  }}
                >
                  {["日", "月", "年"][i]}
                </button>
              ))}
            </div>
          </div>
          <label>
            日期（北京时间）
            <input
              className="button"
              type={day ? "date" : q.period === "year" ? "number" : "month"}
              min={q.period === "year" ? 2000 : undefined}
              max={q.period === "year" ? 2100 : undefined}
              required
              value={q.date}
              onChange={(e) => edit({ date: e.target.value })}
            />
          </label>
          {day && (
            <div>
              <span>小时范围 · 不含结束</span>
              <div className="row">
                {(["startHour", "endHour"] as const).map((k, i) => (
                  <select
                    className="button"
                    key={k}
                    aria-label={i ? "结束小时" : "起始小时"}
                    value={q[k]}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      edit(
                        i
                          ? { endHour: n }
                          : {
                              startHour: n,
                              endHour: Math.max(q.endHour, n + 1),
                            },
                      );
                    }}
                  >
                    {Array.from({ length: 24 }, (_, j) => j + i).map((h) => (
                      <option
                        key={h}
                        disabled={i === 1 && h <= q.startHour}
                        value={h}
                      >
                        {hour(h)}
                      </option>
                    ))}
                  </select>
                ))}
              </div>
            </div>
          )}
          <button className="button primary" disabled={busy}>
            <Search size={15} />
            {busy ? "查询中…" : "分析时段"}
          </button>
        </form>
        {awr && (
          <p className="muted mt-3">
            仅限已获 Oracle Diagnostics Pack
            授权的实例。按需只读查询全库快照，当前小时可能尚未落库。
          </p>
        )}
      </section>
      {stack.length > 0 && (
        <button
          className="link w-fit"
          disabled={busy}
          onClick={() => {
            const last = stack[stack.length - 1];
            back(stack.slice(0, -1));
            set(last.filter);
            selectChart(0);
            show(last);
            choose(0);
            search("");
            fail("");
          }}
        >
          <ArrowLeft size={15} />
          返回 {stack[stack.length - 1].filter.date}
        </button>
      )}
      {error && (
        <p className="critical" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="muted" role="status">
          正在读取历史与采样覆盖情况…
        </p>
      )}
      {data && (
        <>
          <section className="panel">
            <div className="panel-head wrap">
              <h2 className="row">
                <CalendarDays size={17} />
                {data.name} · {data.filter.date}{" "}
                {day ? hour(q.startHour) + " – " + hour(q.endHour) : ""}
              </h2>
              <div className="row wrap">
                <ExcelButton run={() => periodBook(data)} />
                <PrepareReportButton load={() => ({ name: "时段分析-" + data.filter.date + ".md", markdown: data.markdown })} />
                <button
                  className="button"
                  onClick={() =>
                    save(
                      new Blob([data.markdown], {
                        type: "text/markdown;charset=utf-8",
                      }),
                      data.name +
                        "-" +
                        q.source +
                        "-" +
                        q.date +
                        (day ? "-" + q.startHour + "-" + q.endHour : "") +
                        ".md",
                    )
                  }
                >
                  <Download size={15} />
                  导出 Markdown
                </button>
              </div>
            </div>
            <div className="px-5 pb-4">
              <div className="row wrap justify-between">
                <div className="row wrap">
                  <select
                    className="button"
                    aria-label="趋势指标"
                    value={chart}
                    onChange={(e) => selectChart(+e.target.value)}
                  >
                    {metrics.map(([label], i) => (
                      <option key={label} value={i}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <strong>
                    {peak
                      ? number(metric(peak)) +
                        selectedMetric[2] +
                        " · " +
                        peak.label
                      : "无数据"}
                  </strong>
                </div>
                <span className="muted">
                  覆盖 {number(covered)} /{" "}
                  {number(slots.reduce((a, b) => a + total(b), 0))} {unit}
                </span>
              </div>
              <div className="overflow-x-auto">
                <div
                  className={css.plot}
                  style={{ minWidth: slots.length * 32 }}
                >
                  {slots.map((b) => {
                    const v = metric(b);
                    return (
                      <button
                        type="button"
                        key={b.label}
                        disabled={!b.covered && !b.runs.length && v == null}
                        onClick={() => drill(b)}
                        title={
                          b.label +
                          " · " +
                          number(v) +
                          selectedMetric[2] +
                          " · " +
                          drillLabel
                        }
                      >
                        <span className={css.track}>
                          <span
                            style={{
                              height:
                                v == null
                                  ? 0
                                  : Math.max(
                                      2,
                                      Math.min(100, (100 * v) / max),
                                    ) + "%",
                              background:
                                peak === b && v ? "#df792d" : "#386ae8",
                            }}
                          />
                        </span>
                        <span>
                          {day ? b.label.slice(-5, -3) : b.label.slice(-2)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className="muted">
                横轴按{scale}显示，点击查看{drillLabel}
                。灰色表示指标缺失。长请求阈值 {data.warn} 秒。
              </p>
              {data.notes.map((n) => (
                <p key={n} className="muted mt-1">
                  {n}
                </p>
              ))}
            </div>
            <div className={"scroller " + css.grid}>
              <table>
                <thead>
                  <tr>
                    <th>时段起点</th>
                    <th>覆盖{unit}</th>
                    {(awr
                      ? [
                          "主机 CPU 均值 / 峰值 (%)",
                          "SQL CPU (s)",
                          "累计耗时 (s)",
                          "CPU 前三 SQL_ID · 秒",
                          ...(day
                            ? [
                                "ASH 最长 (s)",
                                "阻塞 / I/O / 跨库样本",
                                "样本最多的阻塞组合",
                              ]
                            : []),
                        ]
                      : [
                          "成功 / 失败采样",
                          "活动峰值",
                          "长请求峰值",
                          "阻塞峰值",
                          "最长阻塞等待 (s)",
                        ]
                    ).map((t) => (
                      <th key={t}>{t}</th>
                    ))}
                    <th>下钻</th>
                  </tr>
                </thead>
                <tbody>
                  {slots.map((b) => (
                    <tr key={b.label}>
                      <td>{b.label}</td>
                      <td>
                        {b.covered} / {total(b)}
                      </td>
                      {awr ? (
                        <>
                          <td>
                            {number(b.hostAvg)} / {number(b.hostPeak)}
                          </td>
                          <td>{number(b.sqlCpu)}</td>
                          <td>{number(b.elapsed)}</td>
                          <td>
                            {b.top.length
                              ? b.top.map((s) => (
                                  <div className="font-mono" key={s.sqlId}>
                                    {s.sqlId} · {number(s.cpu)}
                                  </div>
                                ))
                              : "—"}
                          </td>
                          {day && <td>{number(b.runs[0]?.seconds)}</td>}
                          {day && (
                            <td>
                              {number(b.blockedSamples)} / {number(b.ioSamples)}{" "}
                              / {number(b.linkSamples)}
                            </td>
                          )}
                          {day && (
                            <td style={{ whiteSpace: "normal", minWidth: 260 }}>
                              {b.mainBlock || "—"}
                            </td>
                          )}
                        </>
                      ) : (
                        <>
                          <td>
                            {b.samples} / {b.gaps}
                          </td>
                          <td>{number(b.active)}</td>
                          <td>{number(b.slow)}</td>
                          <td>{number(b.blocked)}</td>
                          <td>{number(b.longest)}</td>
                        </>
                      )}
                      <td>
                        {b.covered || b.runs.length || b.hostPeak != null ? (
                          <button className="link" onClick={() => drill(b)}>
                            {drillLabel}
                          </button>
                        ) : (
                          "暂无数据"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          {awr && (
            <section className="panel" id="rankings">
              <div className="panel-head wrap">
                <h2>所选区间 · SQL Top 50</h2>
                <div className="row wrap">
                  <input
                    className="button"
                    type="search"
                    placeholder="搜索 SQL_ID、表名或原文"
                    value={term}
                    onChange={(e) => search(e.target.value)}
                  />
                  {!!data.ranks.length && (
                    <select
                      aria-label="排名指标"
                      className="button"
                      value={rank}
                      onChange={(e) => choose(+e.target.value)}
                    >
                      {data.ranks.map((r, i) => (
                        <option key={r.name} value={i}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
              <p className="px-5 pb-4 muted">
                按 SQL_ID 合并快照增量，CPU 占比相对已捕获
                SQL。执行次数为零时均值留空。程序类别仅作线索。
              </p>
              <div className={"scroller " + css.grid}>
                <table>
                  <thead>
                    <tr>
                      {[
                        "排名",
                        "SQL_ID",
                        "SQL 原文",
                        "执行次数",
                        "耗时 (s)",
                        "平均耗时 (ms)",
                        "程序类别",
                        "CPU (s)",
                        "CPU 占比 %",
                        "逻辑读",
                        "平均 CPU (ms)",
                        "平均逻辑读",
                        "计划数",
                      ].map((t) => (
                        <th key={t}>{t}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(
                      (s, i) =>
                        matches(s.sqlId) && (
                          <tr key={s.sqlId}>
                            <td>{i + 1}</td>
                            <td>
                              <button
                                className="link font-mono"
                                onClick={() => search(s.sqlId)}
                              >
                                {s.sqlId}
                              </button>
                            </td>
                            <td>
                              <SqlText
                                id={s.sqlId}
                                text={data.texts[s.sqlId]}
                              />
                            </td>
                            <td>{number(s.executions)}</td>
                            <td>{number(s.elapsed)}</td>
                            <td>{number(s.avgMs)}</td>
                            <td>{s.category}</td>
                            {[
                              s.cpu,
                              s.share,
                              s.reads,
                              s.cpuMs,
                              s.avgReads,
                              s.plans,
                            ].map((v, j) => (
                              <td key={j}>{number(v)}</td>
                            ))}
                          </tr>
                        ),
                    )}
                  </tbody>
                </table>
              </div>
              {!rows.some((s) => matches(s.sqlId)) && (
                <p className="p-5 muted">没有匹配的榜单记录。</p>
              )}
            </section>
          )}
          {awr && day && (
            <section className="panel">
              <div className="panel-head wrap">
                <h2>单次长执行 · 历史 ASH</h2>
                <select
                  aria-label="长执行统计"
                  className="button"
                  value={hourly ? "hour" : "range"}
                  onChange={(e) => split(e.target.value === "hour")}
                >
                  <option value="range">区间去重 · 最长 50 次</option>
                  <option value="hour">按小时 · 各 50 次</option>
                </select>
              </div>
              <p className="px-5 pb-4 muted">
                观测秒数为执行开始至统计窗口最后样本的时长下限，跨小时请勿累加。CPU
                与等待均为样本数。
              </p>
              <div className={"scroller " + css.grid}>
                <table>
                  <thead>
                    <tr>
                      {[
                        "观测 (s)",
                        "SQL_ID",
                        "SQL 原文",
                        "PGA 峰值 MB",
                        "程序",
                        "类别",
                        "实例 / SID",
                        "执行开始",
                        "最后观测",
                        "CPU / 等待",
                        "跨库样本",
                        "末次事件",
                        "阻塞 SID",
                      ].map((t) => (
                        <th key={t}>{t}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {runs
                      .filter((r) => matches(r.sqlId))
                      .map((r, i) => (
                        <tr key={i}>
                          <td>{number(r.seconds)}</td>
                          <td className="font-mono">{r.sqlId}</td>
                          <td>
                            <SqlText id={r.sqlId} text={data.texts[r.sqlId]} />
                          </td>
                          <td>{number(r.pgaMb)}</td>
                          <td>{r.program || "—"}</td>
                          <td>{r.category}</td>
                          <td>
                            {r.instance} / {r.sid}
                          </td>
                          <td>{r.started}</td>
                          <td>{r.last}</td>
                          <td>
                            {r.cpu} / {r.waits}
                          </td>
                          <td>{r.dbLink}</td>
                          <td>{r.event || "—"}</td>
                          <td>{r.blocker || "—"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {!runs.some((r) => matches(r.sqlId)) && (
                <p className="p-5 muted">未取得匹配的长执行样本。</p>
              )}
              <details className="p-5 muted">
                <summary className="cursor-pointer">实际快照边界</summary>
                {slots
                  .flatMap((b) => b.windows)
                  .map((w) => (
                    <p key={w}>{w}</p>
                  ))}
              </details>
            </section>
          )}
        </>
      )}
    </>
  );
}
