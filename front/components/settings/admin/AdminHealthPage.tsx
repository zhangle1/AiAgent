"use client";

import Link from "next/link";
import { Activity, ArrowUpRight, BarChart3, CalendarDays, RefreshCw, Server, ShieldCheck } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { SettingsPageHeader } from "@/components/settings/layout/SettingsShell";
import { AdminApiError, getAdminHealth, getAdminHealthHistory } from "@/lib/admin-api";
import type { AdminHealthHistory, AdminHealthPeriod, AdminHealthSnapshot, DeliveryLatency, HealthHistoryPeriod } from "@/lib/admin-health-types";

const refreshMs = 30_000;
const timestamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const minuteLabel = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const integer = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

export function AdminHealthPage() {
  const [snapshot, setSnapshot] = useState<AdminHealthSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let current = true;
    let denied = false;
    let request: AbortController | undefined;
    let timer: number | undefined;

    const refresh = async () => {
      if (request || denied || document.hidden) return;
      window.clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      setRefreshing(true);
      let timedOut = false;
      const deadline = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 10_000);
      try {
        const data = await getAdminHealth(controller.signal);
        if (!current) return;
        setSnapshot(data);
        setError("");
      } catch (failure) {
        if (!current) return;
        if (failure instanceof AdminApiError && (failure.status === 401 || failure.status === 403)) {
          denied = true;
          setSnapshot(null);
          setError(failure.status === 401 ? "登录已失效，请重新登录。" : "仅管理员可查看系统健康度。");
        } else {
          setError(timedOut ? "读取系统健康度超时。" : "暂时无法读取系统健康度，请稍后重试。");
        }
      } finally {
        window.clearTimeout(deadline);
        request = undefined;
        if (current) {
          setRefreshing(false);
          if (!denied && !document.hidden) timer = window.setTimeout(refresh, refreshMs);
        }
      }
    };

    const visibilityChanged = () => {
      if (document.hidden) window.clearTimeout(timer);
      else void refresh();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    void refresh();
    return () => {
      current = false;
      window.clearTimeout(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [refreshKey]);

  return (
    <section className="min-w-0">
      <SettingsPageHeader
        title="系统健康度"
        description="观察当前后端实例的普通 Web 聊天投递、数据库连接和进程负载。"
        action={
          <div className="flex flex-wrap gap-2">
            {snapshot && <a href="#health-history" className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-blue-700 hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
              <CalendarDays size={14} aria-hidden />历史汇总
            </a>}
            <button type="button" disabled={refreshing} onClick={() => setRefreshKey((value) => value + 1)}
              className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-60">
              <RefreshCw size={14} aria-hidden className={refreshing ? "motion-safe:animate-spin" : undefined} />
              刷新
            </button>
          </div>
        }
      />
      {error && (
        <p role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {error}{snapshot && " 当前显示上次成功的快照。"}
        </p>
      )}
      {!snapshot && refreshing && !error && (
        <p role="status" className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">正在采集健康数据…</p>
      )}
      {snapshot && <HealthSnapshot snapshot={snapshot} stale={Boolean(error)} />}
      {snapshot && <HealthHistory refreshKey={refreshKey} />}
    </section>
  );
}

const historyPeriods = [["day", "按天"], ["month", "按月"], ["year", "按年"]] as const;
const historyColumns = ["周期", "完成", "失败", "失败率", "首段 P95", "完成 P95", "SQL 可连接率", "工作集峰值", ""];

function HealthHistory({ refreshKey }: { refreshKey: number }) {
  const [period, setPeriod] = useState<HealthHistoryPeriod>("day");
  const [through, setThrough] = useState("");
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState("");
  const [result, setResult] = useState<{ key: string; data?: AdminHealthHistory; error?: string } | null>(null);
  const key = `${period}:${through}:${refreshKey}:${revision}`;
  const current = result?.key === key ? result : null;
  const history = current?.data;
  const selected = history?.periods.find(item => item.period_start === selection);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    void getAdminHealthHistory(period, through, controller.signal)
      .then(data => { if (active) setResult({ key, data }); })
      .catch(error => {
        if (!active) return;
        const message = controller.signal.aborted ? "读取历史记录超时。" :
          error instanceof AdminApiError && error.status === 401 ? "登录已失效，请重新登录。" :
          error instanceof AdminApiError && error.status === 403 ? "仅管理员可查看历史汇总。" : "暂时无法读取历史记录。";
        setResult({ key, error: message });
      }).finally(() => window.clearTimeout(timer));
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [key, period, through]);

  return <div id="health-history" className="mt-5 scroll-mt-4">
    <Section title="历史汇总" icon={<CalendarDays size={17} aria-hidden />}>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="汇总周期" className="inline-flex rounded-lg bg-slate-100 p-1 text-sm font-medium">
          {historyPeriods.map(([value, label]) => <button key={value} type="button" aria-pressed={period === value}
            onClick={() => { setPeriod(value); setSelection(""); }}
            className={`rounded-md px-3 py-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${period === value ? "bg-white text-blue-700 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>{label}</button>)}
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600">截至日期
          <input type="date" min="2000-01-01" max={result?.data?.today} value={through || result?.data?.today || ""}
            onChange={event => { if (!event.target.value || event.target.validity.valid) { setThrough(event.target.value); setSelection(""); } }}
            className="min-h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />
        </label>
      </div>
      {history && <p className="mt-3 text-xs leading-5 text-slate-600">北京时间 {history.from_date} 至 {history.through_date}
        {history.latest_observation_utc && <> · 最后记录 <time dateTime={history.latest_observation_utc}>{timestamp.format(new Date(history.latest_observation_utc))}</time></>}
      </p>}
      {!current && <p role="status" className="mt-3 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">正在读取历史记录…</p>}
      {current?.error && <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        <p role="alert">{current.error}</p>
        <button type="button" onClick={() => setRevision(value => value + 1)} className="rounded-md px-2 py-1 font-medium hover:bg-amber-100">重试</button>
      </div>}
      {history?.periods.length === 0 && <p className="mt-3 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">这个时间范围内暂无已保存的记录。</p>}
      {history && history.periods.length > 0 && <div className="mt-3 overflow-x-auto">
        <table aria-label="系统健康度历史汇总" className="w-full min-w-[44rem] border-collapse text-right text-xs tabular-nums">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600"><tr>
            {historyColumns.map((title, index) => <th key={title} scope="col" className={`whitespace-nowrap px-2 py-2.5 font-medium ${index === 0 ? "text-left" : ""}`}>
              {title || <span className="sr-only">操作</span>}
            </th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100 text-slate-800">{history.periods.map(item => {
            const label = period === "day" ? item.period_start : item.period_start.slice(0, period === "month" ? 7 : 4);
            const judged = item.outcomes.completed + item.outcomes.failed + item.outcomes.steered;
            const probed = item.database_reachable + item.database_unavailable;
            return <tr key={item.period_start} className={selected === item ? "bg-blue-50/60" : undefined}>
              <th scope="row" className="whitespace-nowrap px-2 py-2.5 text-left font-medium">{label}</th>
              <td className="px-2">{integer.format(item.outcomes.completed)}</td>
              <td className={item.outcomes.failed ? "px-2 text-rose-700" : "px-2"}>{integer.format(item.outcomes.failed)}</td>
              <td className="px-2">{judged ? percent.format(item.outcomes.failed / judged) : "—"}</td>
              <td className="px-2">{formatLatency(item.first_content.p95_ms)}</td>
              <td className="px-2">{formatLatency(item.completion.p95_ms)}</td>
              <td className="px-2">{probed ? percent.format(item.database_reachable / probed) : "—"}</td>
              <td className="whitespace-nowrap px-2">{item.runtime_samples ? formatMemory(item.working_set_peak_bytes) : "—"}</td>
              <td className="whitespace-nowrap px-2"><button type="button" aria-expanded={selected === item}
                onClick={() => setSelection(selected === item ? "" : item.period_start)} className="rounded-md px-1.5 py-1 font-medium text-blue-700 hover:bg-blue-100">
                {selected === item ? "收起" : "明细"}
              </button></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {selected && <HealthHistoryDetails period={selected} />}
    </Section>
  </div>;
}

function HealthHistoryDetails({ period }: { period: AdminHealthPeriod }) {
  const { outcomes } = period;
  return <div className="mt-4 grid gap-4 rounded-xl border border-slate-200 p-3 lg:grid-cols-2">
    <div>
      <h3 className="mb-1 text-sm font-semibold text-slate-900">投递延迟</h3>
      <LatencyTable rows={[["开始执行", period.start], ["首段正文", period.first_content], ["确认完成", period.completion]]} />
    </div>
    <dl className="divide-y divide-slate-100 text-xs">
      <DataRow label="记录覆盖">{period.recorded_days} 天 · {period.runtime_samples} 次进程采样</DataRow>
      <DataRow label="等待峰值 / 执行峰值">{period.waiting_peak} / {period.running_peak}</DataRow>
      <DataRow label="取消 / 挂起 / 追加 / 未确认">{outcomes.cancelled} / {outcomes.held} / {outcomes.steered} / {outcomes.interrupted}</DataRow>
      <DataRow label="SQL 可连接 / 失败 / 未配置">{period.database_reachable} / {period.database_unavailable} / {period.database_unconfigured}</DataRow>
      <DataRow label="成功探测平均耗时">{period.database_mean_ms === null ? "—" : `${number.format(period.database_mean_ms)} ms`}</DataRow>
      <DataRow label="托管内存 / 线程池待处理峰值">{period.runtime_samples ? `${formatMemory(period.managed_memory_peak_bytes)} / ${period.thread_pool_pending_peak}` : "—"}</DataRow>
    </dl>
  </div>;
}

function HealthSnapshot({ snapshot, stale }: { snapshot: AdminHealthSnapshot; stale: boolean }) {
  const { database, delivery, runtime } = snapshot;
  const outcomes = delivery.outcomes;
  const resolved = outcomes.completed + outcomes.failed + outcomes.steered;
  const failureRate = resolved === 0 ? null : outcomes.failed / resolved;
  const highFailure = resolved >= 10 && (failureRate ?? 0) >= 0.05;
  const assessment = stale ? "数据已过期" : database.status === "unavailable" ? "数据库探测失败" :
    highFailure ? "投递失败率偏高" : database.status === "unconfigured" ? "数据库未配置" :
    resolved < 10 ? "投递样本不足" : "观测指标正常";
  const assessmentColor = stale ? "bg-amber-50 text-amber-900" :
    database.status === "unavailable" ? "bg-rose-50 text-rose-800" :
    highFailure || database.status === "unconfigured" ? "bg-amber-50 text-amber-900" :
    resolved < 10 ? "bg-slate-100 text-slate-700" : "bg-emerald-50 text-emerald-800";
  const lastMinute = delivery.minutes.at(-1);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
        <span className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm font-semibold ${assessmentColor}`}>
          <Activity size={15} aria-hidden />{assessment}
        </span>
        <p className="text-xs text-slate-600">
          北京时间 <time dateTime={snapshot.sampled_at_utc}>{timestamp.format(new Date(snapshot.sampled_at_utc))}</time>
          <span className="mx-2" aria-hidden>·</span>页面可见时每 30 秒刷新
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric label="等待开始" value={integer.format(delivery.waiting)} description="当前进程已受理的投递" />
        <Metric label="正在执行" value={integer.format(delivery.running)} description="当前进程已开始的轮次" />
        <Metric label="本分钟已完成" value={integer.format(lastMinute?.completed ?? 0)} description={`最近 ${delivery.window_minutes} 分钟完成 ${integer.format(outcomes.completed)} 轮`} />
        <Metric label="投递失败率" value={failureRate === null ? "—" : percent.format(failureRate)}
          description={`${integer.format(outcomes.failed)} 次失败 / ${integer.format(resolved)} 次已判定投递`} />
      </dl>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <Section title="可扩展性" icon={<BarChart3 size={17} aria-hidden />}>
          <p className="mt-2 text-sm text-slate-600">最近 {delivery.window_minutes} 分钟的每分钟完成与失败数。</p>
          <DeliveryTrend minutes={delivery.minutes} windowMinutes={delivery.window_minutes} />
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">投递延迟</h3>
            <p className="mb-2 mt-1 text-xs leading-5 text-slate-600">从收到提交开始计时，分位数为直方图估算上界。</p>
            <LatencyTable rows={[
              ["开始执行", delivery.start],
              ["首段正文", delivery.first_content],
              ["确认完成", delivery.completion],
            ]} />
          </div>
        </Section>

        <div className="space-y-5">
          <Section title="可靠性" icon={<ShieldCheck size={17} aria-hidden />}>
            <dl className="mt-3 divide-y divide-slate-100 text-sm">
              <DataRow label="SQL Server">
                <span className={database.status === "reachable" ? "text-emerald-800" : "text-rose-800"}>
                  {database.status === "reachable" ? "可连接" : database.status === "unavailable" ? "探测失败" : "未配置"}
                </span>
                {database.status === "reachable" && database.elapsed_ms !== null && <span className="ml-2 text-slate-600">{number.format(database.elapsed_ms)} ms</span>}
              </DataRow>
              <DataRow label="数据库探测时间">
                <time dateTime={database.checked_at_utc}>{timestamp.format(new Date(database.checked_at_utc))}</time>
              </DataRow>
              <DataRow label="失败 / 取消">{integer.format(outcomes.failed)} / {integer.format(outcomes.cancelled)}</DataRow>
              <DataRow label="挂起 / 原生追加 / 未确认结束">{integer.format(outcomes.held)} / {integer.format(outcomes.steered)} / {integer.format(outcomes.interrupted)}</DataRow>
            </dl>
            <p className="mt-3 text-xs leading-5 text-slate-600">失败率分母为完成、失败和成功追加。样本达到 10 次且失败率达到 5% 时提示关注。</p>
          </Section>

          <Section title="可维护性" icon={<Server size={17} aria-hidden />}>
            <dl className="mt-3 divide-y divide-slate-100 text-sm">
              <DataRow label="运行版本">
                <span title={runtime.build} className="break-all">{displayBuild(runtime.build)}</span>
                <span className="ml-2 text-slate-600">{runtime.framework}</span>
              </DataRow>
              <DataRow label="进程已运行">{formatUptime(runtime.uptime_seconds)}</DataRow>
              <DataRow label="工作集 / 托管内存">{formatMemory(runtime.working_set_bytes)} / {formatMemory(runtime.managed_memory_bytes)}</DataRow>
              <DataRow label="逻辑处理器 / 线程池待处理">{integer.format(runtime.logical_processors)} / {integer.format(runtime.thread_pool_pending_work_items)}</DataRow>
            </dl>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
              <Link className="inline-flex items-center gap-1 text-blue-700 hover:underline" href="/settings/admin/agents">代理配置 <ArrowUpRight size={13} aria-hidden /></Link>
              <Link className="inline-flex items-center gap-1 text-blue-700 hover:underline" href="/settings/admin/usage">用户流量 <ArrowUpRight size={13} aria-hidden /></Link>
            </div>
          </Section>
        </div>
      </div>
      <p className="text-xs leading-5 text-slate-600">投递指标在进程启动后开始累计。目标模式、知识任务、桌面本地 Agent 和历史挂起积压在此面板的观测范围之外。</p>
    </div>
  );
}

function Metric({ label, value, description }: { label: string; value: string; description: string }) {
  return <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4">
    <dt className="text-xs font-medium text-slate-600">{label}</dt>
    <dd className="mt-2 break-words text-2xl font-semibold tabular-nums tracking-tight text-slate-900">{value}</dd>
    <dd className="mt-1 text-xs leading-5 text-slate-500">{description}</dd>
  </div>;
}

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
    <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
      <span className="text-blue-700">{icon}</span>{title}
    </h2>
    {children}
  </section>;
}

function DataRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2.5">
    <dt className="text-slate-600">{label}</dt>
    <dd className="max-w-full font-medium tabular-nums text-slate-800">{children}</dd>
  </div>;
}

function DeliveryTrend({ minutes, windowMinutes }: {
  minutes: AdminHealthSnapshot["delivery"]["minutes"];
  windowMinutes: number;
}) {
  const max = Math.max(0, ...minutes.map((item) => item.completed + item.failed));
  if (!max) return <p className="mt-4 grid h-36 place-items-center rounded-lg bg-slate-50 px-3 text-center text-sm text-slate-500">当前窗口暂无完成或失败记录</p>;

  const formatMinute = (value: string) => minuteLabel.format(new Date(value));
  const chartLabel = minutes.map((item) => `${formatMinute(item.minute_utc)} 完成 ${item.completed}、失败 ${item.failed}`).join("；");
  const first = minutes[0];
  const last = minutes.at(-1) ?? first;
  return (
    <figure className="mt-4 rounded-lg bg-slate-50 px-3 py-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-blue-600" />完成</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-rose-500" />失败</span>
        <span className="ml-auto tabular-nums">峰值 {integer.format(max)} 次/分</span>
      </div>
      <div role="img" aria-label={chartLabel} className="mt-3 grid h-24 items-end gap-0.5 border-b border-slate-200 sm:gap-1"
        style={{ gridTemplateColumns: `repeat(${windowMinutes}, minmax(0, 1fr))` }}>
        {minutes.map((item, index) => (
          <div key={item.minute_utc} title={`${formatMinute(item.minute_utc)} · 完成 ${item.completed} · 失败 ${item.failed}`}
            className="flex h-full flex-col justify-end overflow-hidden rounded-t-[3px]"
            style={index === 0 ? { gridColumnStart: windowMinutes - minutes.length + 1 } : undefined}>
            <div className="bg-rose-500" style={{ height: `${item.failed / max * 100}%` }} />
            <div className="bg-blue-600" style={{ height: `${item.completed / max * 100}%` }} />
          </div>
        ))}
      </div>
      <figcaption className="mt-1.5 flex justify-between text-xs tabular-nums text-slate-600">
        <span>{formatMinute(new Date(Date.parse(last.minute_utc) - (windowMinutes - 1) * 60_000).toISOString())}</span>
        <span>{formatMinute(last.minute_utc)} · 本分钟</span>
      </figcaption>
    </figure>
  );
}

function LatencyTable({ rows }: { rows: Array<[string, DeliveryLatency]> }) {
  return (
    <table aria-label="投递延迟分位数" className="w-full border-collapse text-right text-xs tabular-nums">
      <thead className="border-b border-slate-200 text-slate-600">
        <tr>{["阶段", "P50", "P95", "P99", "样本"].map((heading, index) => (
          <th scope="col" key={heading} className={index === 0 ? "py-2 pr-1 text-left font-medium" : "py-2 pl-1 font-medium"}>{heading}</th>
        ))}</tr>
      </thead>
      <tbody className="divide-y divide-slate-100 text-slate-800">
        {rows.map(([label, latency]) => <tr key={label}>
          <th scope="row" className="py-2.5 pr-1 text-left font-medium">{label}</th>
          {[latency.p50_ms, latency.p95_ms, latency.p99_ms].map((value, index) => <td key={index} className="py-2.5 pl-1">{formatLatency(value)}</td>)}
          <td className="py-2.5 pl-1">{integer.format(latency.samples)}</td>
        </tr>)}
      </tbody>
    </table>
  );
}

function formatLatency(value: number | null) {
  if (value === null) return "—";
  if (value > 86_400_000) return ">24h";
  return value >= 1000 ? `${number.format(value / 1000)}s` : `${integer.format(value)}ms`;
}

function formatMemory(bytes: number) {
  return `${number.format(bytes / 1024 ** 2)} MiB`;
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3_600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分钟`;
  return minutes ? `${minutes} 分钟` : `${seconds} 秒`;
}

function displayBuild(build: string) {
  const [version, metadata] = build.split("+", 2);
  return metadata ? `${version}+${metadata.slice(0, 12)}` : version;
}
