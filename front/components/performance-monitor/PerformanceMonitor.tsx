"use client";
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import {
  HubConnectionBuilder,
  HttpTransportType,
  LogLevel,
} from "@microsoft/signalr";
import {
  Activity,
  FolderOpen,
  Database,
  Clock3,
  ChevronDown,
  RefreshCw,
  Pause,
  Play,
  FlaskConical,
  Maximize,
  Minimize,
  CalendarDays,
  Sparkles,
} from "lucide-react";
import { getCodeProjects } from "@/lib/code-repository-api";
import { SamplingButton } from "./components/SamplingButton";
import { api, performanceMonitorApi, DataSet, Target, type MonitorProject, query, stamp, targetLabel } from "@/lib/performance-monitor-api";
import { Overview, Chains, HostView } from "./components/Monitor";
import { Requests, Detail, Selection } from "./components/Requests";
import Workbench from "./components/diagnostics/Workbench";
import { Settings, type Profile } from "./components/Account";
import Setup from "./components/Setup";
import DbaView from "./components/diagnostics/DbaView";
import PeriodView from "./components/diagnostics/PeriodView";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { performanceMonitorViews, monitorViewIndex, monitorViewPath } from "@/lib/performance-monitor-navigation";
import { ImportSqlReport, ReportHandoff } from "./ReportHandoff";
import Replay from "./components/Replay";
import { refreshBranding, usePlatformName } from "./lib/branding";

const now = () => Math.floor(Date.now() / 1000);
export function PerformanceMonitor() {
  const name = usePlatformName();
  useEffect(() => {
    void refreshBranding();
    window.addEventListener("focus", refreshBranding);
    return () => window.removeEventListener("focus", refreshBranding);
  }, []);
  const [user, enter] = useState<Profile>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setError("");
    const controller = new AbortController();
    api<Profile>("profile", "GET", undefined, controller.signal).then(enter).catch((value: Error) => {
      if (!controller.signal.aborted) setError(value.message);
    });
    return () => controller.abort();
  }, [attempt]);
  if (error) return <div className="performance-monitor p-6"><div className="panel empty" role="alert">{error} <button onClick={() => retry(count => count + 1)} className="button">重试</button></div></div>;
  if (!user || !name) return <div className="performance-monitor p-6" role="status">正在加载性能监测…</div>;
  return <div className="performance-monitor"><ReportHandoff><Monitor user={user} enter={enter} /></ReportHandoff></div>;
}
function Monitor({
  user,
  enter,
}: {
  user: Profile;
  enter: React.Dispatch<React.SetStateAction<Profile | undefined>>;
}) {
  const admin = user.role === "admin";
  const name = usePlatformName();
  const update = useCallback(
    (seconds: number) => enter((old) => (old ? { ...old, seconds } : old)),
    [enter],
  );
  const [items, setTargets] = useState<Target[]>([]);
  const [targetsLoaded, setTargetsLoaded] = useState(false);
  const [projects, setProjects] = useState<MonitorProject[]>([]);
  const [projectError, setProjectError] = useState("");
  const [projectId, selectProject] = useState(0);
  const targets = useMemo(() => {
    const labels = new Map(projects.map(p => [p.id, p.display_name || p.name]));
    return items.filter(t => !projectId || (t.projectId ?? -1) === projectId).map(t => ({
      ...t, projectName: t.projectId ? labels.get(t.projectId) || "项目 #" + t.projectId : "",
    }));
  }, [items, projects, projectId]);
  const loadProjects = useCallback(() => {
    getCodeProjects().then(list => {
      setProjects(list.map(({ id, display_name, name }) => ({ id, display_name, name })));
      setProjectError("");
    }).catch(() => setProjectError("项目列表加载失败"));
  }, []);
  useEffect(loadProjects, [loadProjects]);
  const [id, setId] = useState("");
  const searchParams = useSearchParams();
  const page = monitorViewIndex(searchParams.get("view"));
  const selectedHour = Number(searchParams.get("hour"));
  const hourStart = page === 6 && Number.isSafeInteger(selectedHour) && selectedHour > 0 ? selectedHour : undefined;
  function setPage(index: number, hour?: number) {
    const view = performanceMonitorViews[index];
    if (!view || (index === page && hour === hourStart)) return;
    const path = monitorViewPath(view.id);
    window.history.pushState(null, "", hour === undefined ? path : path + "&hour=" + hour);
  }
  const [dbaDatabase, setDbaDatabase] = useState("");
  useEffect(() => { if (page !== 9) setDbaDatabase(""); }, [page]);
  const [minutes, setMinutes] = useState(15);
  const [end, setEnd] = useState<number>();
  const [cursor, setCursor] = useState(0);
  const [data, setData] = useState<DataSet>();
  const [error, setError] = useState("");
  const loadingWindow = useRef(false);
  const [tick, refresh] = useState(0);
  const [fullscreen, setFull] = useState(false);
  const [selected, inspect] = useState<Selection>();
  const [live, setLive] = useState(false);
  const target = targets.find((t) => t.id === id);
  const paused = !!target?.paused;
  function setSampling(item: Target) {
    setTargets(list => list.map(t => t.id === item.id ? item : t));
    if (id === item.id) refresh(n => n + 1);
  }
  function switchTo(id: string) {
    setId(id);
    setDbaDatabase("");
    setData(undefined);
    refresh(n => n + 1);
    setEnd(undefined);
    inspect(undefined);
  }
  const targetRequest = useRef(0);
  const reload = useCallback(
    (wanted?: string) => {
      const request = ++targetRequest.current;
      api<Target[]>("targets")
        .then((items) => {
          if (request !== targetRequest.current) return;
          setTargets(items);
          setTargetsLoaded(true);
          setError("");
          if (!items.length) {
            setId("");
            setData(undefined);
            setEnd(undefined);
            inspect(undefined);
            return;
          }
          if (wanted) {
            selectProject(items.find(t => t.id === wanted)?.projectId ?? 0);
            return switchTo(wanted);
          }
          const first = items.find((t) => t.id !== "demo")?.id || items[0].id;
          setId((current) =>
            items.some((t) => t.id === current) ? current : first,
          );
          refresh(n => n + 1);
        })
        .catch((e) => {
          if (request === targetRequest.current) setError(e.message);
        });
    },
    [],
  );
  useEffect(() => {
    if (!target && id !== (targets[0]?.id ?? "")) switchTo(targets[0]?.id ?? "");
  }, [targets, target, id]);
  useEffect(() => {
    reload();
    const onFull = () => setFull(!!document.fullscreenElement);
    const sync = () => reload();
    window.addEventListener("focus", sync);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("fullscreenchange", onFull);
    };
  }, [reload]);
  useEffect(() => {
    if (!target || end || page >= 5) return;
    let closed = false;
    const hub = new HubConnectionBuilder()
      .withUrl(performanceMonitorApi + "/live", {
        transport: HttpTransportType.WebSockets | HttpTransportType.LongPolling,
      })
      .configureLogging(LogLevel.None)
      .withAutomaticReconnect()
      .build();
    hub.on("interval", update);
    hub.on("targetsChanged", () => { if (!closed) reload(); });
    hub.on("sample", (key: string) => {
      if (!closed && !paused && id === key && !loadingWindow.current)
        refresh((n) => n + 1);
    });
    hub.onreconnecting(() => setLive(false));
    hub.onreconnected(() => setLive(true));
    hub.onclose(() => {
      if (!closed) setLive(false);
    });
    hub
      .start()
      .then(() => {
        if (!closed) setLive(true);
      })
      .catch(() => {});
    let lastUpdate = Date.now();
    hub.on("sample", (key: string) => {
      if (key === id) lastUpdate = Date.now();
    });
    const interval = paused ? undefined : setInterval(() => {
      if (
        !loadingWindow.current &&
        (hub.state !== "Connected" ||
          Date.now() - lastUpdate > user.seconds * 2000 + 2000)
      )
        refresh((n) => n + 1);
    }, user.seconds * 1000);
    return () => {
      closed = true;
      clearInterval(interval);
      setLive(false);
      void hub.stop().catch(() => {});
    };
  }, [id, end, page >= 5, user.seconds, update, paused, !!target, reload]);
  useEffect(() => {
    if (!target || page >= 5) return;
    let stopped = false;
    loadingWindow.current = true;
    api<DataSet>(query(id, minutes, end))
      .then((d) => {
        if (!stopped) {
          setData(d);
          setError("");
        }
      })
      .catch((e) => {
        if (!stopped) {
          setData(undefined);
          setError(e.message);
        }
      })
      .finally(() => {
        if (!stopped) loadingWindow.current = false;
      });
    return () => {
      stopped = true;
      loadingWindow.current = false;
    };
  }, [id, minutes, end, tick, page >= 5, !!target]);
  function go(n: number) {
    if (n === 4) {
      const t = end || data?.frame?.at || now();
      setEnd(t);
      setCursor(t);
    } else if (page === 4 && cursor && n !== 5) setEnd(cursor);
    setPage(n);
  }
  function seek(t: number) {
    setCursor(t);
    setEnd(end || data?.frame?.at || now());
    setPage(4);
  }
  function resume() {
    setEnd(undefined);
    if (page === 4) setPage(0);
    refresh((n) => n + 1);
  }
  useEffect(() => {
    if (page !== 4 || end) return;
    const time = data?.frame?.at ?? now();
    setEnd(time);
    setCursor(time);
  }, [page, end, data?.frame?.at]);
  const frame = data?.frame;
  const connected = !!frame && !error && !frame.error;
  return (
      <div className="monitor-workspace">
        <header>
          <Activity size={17} />
          <b>{name}</b>
          <div className="header-right">
            {page < 5 && (
              <button className="link" onClick={() => go(6)}>
                <Sparkles size={15} />
                AI 诊断
              </button>
            )}
            {id === "demo" && page < 5 && (
              <span className="demo">
                <FlaskConical size={14} />
                演示数据
              </span>
            )}
            <button
              className="wide"
              title="切换全屏"
              onClick={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
                else void document.documentElement.requestFullscreen();
              }}
            >
              {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
            </button>
            <span className="wide">
              {user.login} · {admin ? "管理员" : "普通用户"}
            </span>
          </div>
        </header>
        <main>
          <div className="toolbar">
            <div className="row wrap">
              <h1>{performanceMonitorViews[page].label}</h1>
              {page !== 8 && (
                <label className="picker">
                  <FolderOpen size={16} />
                  <select aria-label="筛选项目" value={projectId} onChange={e => {
                    const value = Number(e.target.value);
                    selectProject(value);
                    const available = items.filter(t => !value || (t.projectId ?? -1) === value);
                    if (!available.some(t => t.id === id)) switchTo(available[0]?.id ?? "");
                  }}>
                    <option value={0}>全部项目</option>
                    {projects.map(p => <option key={p.id} value={p.id}>{p.display_name || p.name}</option>)}
                    {items.some(t => !t.projectId) && <option value={-1}>未分配</option>}
                  </select>
                  <ChevronDown size={14} />
                </label>
              )}
              {projectError && <button className="link critical" onClick={loadProjects}>{projectError}，重试</button>}
              {target && page < 5 && (
                <span
                  className={
                    "state " + (paused || end ? "gray" : connected ? "green" : "orange")
                  }
                >
                  <i />
                  {paused ? "采集已暂停" : end
                    ? "已冻结刷新"
                    : connected
                      ? live
                        ? "实时监测"
                        : "定时刷新"
                      : "等待采集"}
                </span>
              )}
            </div>
            {page === 6 && <ImportSqlReport />}
            {target && page < 5 && (
              <div className="tools">
                <label className="picker">
                  <Database size={16} />
                  <select
                    aria-label="监测实例"
                    value={id}
                    onChange={(e) => switchTo(e.target.value)}
                  >
                    {targets.map((t) => (
                      <option value={t.id} key={t.id}>
                        {targetLabel(t)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} />
                </label>
                <label className="picker">
                  <Clock3 size={16} />
                  <select
                    aria-label="时间范围"
                    value={minutes}
                    onChange={(e) => setMinutes(+e.target.value)}
                  >
                    {[5, 15, 30, 60, 120].map((m) => (
                      <option key={m} value={m}>
                        {end ? "区间 " : "最近 "}
                        {m} 分钟
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} />
                </label>
                {admin && target.id !== "demo" && <SamplingButton key={id} target={target} onChange={setSampling} />}
                <button
                  title={end ? "返回当前时间" : "仅冻结当前页面刷新"}
                  aria-label={end ? "返回当前" : "仅冻结当前页面刷新"}
                  className="button"
                  onClick={() => (end ? resume() : setEnd(frame?.at || now()))}
                >
                  {end ? (
                    <>
                      <Play size={14} />
                      返回当前
                    </>
                  ) : (
                    <Pause size={15} />
                  )}
                </button>
                <button
                  className="button"
                  title="刷新数据"
                  onClick={() => refresh((n) => n + 1)}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            )}
          </div>
          {end && page < 5 && (
            <div className="panel date-row">
              <CalendarDays size={16} />
              {page !== 4 && <span className="warning">当前显示历史快照，点「返回当前」查看最新采样。</span>}
              区间结束
              <input
                type="datetime-local"
                aria-label="区间结束"
                step={1}
                value={new Date(
                  (end - new Date(end * 1000).getTimezoneOffset() * 60) * 1000,
                )
                  .toISOString()
                  .slice(0, 19)}
                onChange={(e) => {
                  const t = Math.floor(
                    new Date(e.target.value).getTime() / 1000,
                  );
                  if (t > 0) {
                    setEnd(Math.min(now(), t));
                    setCursor(Math.min(now(), t));
                  }
                }}
              />
            </div>
          )}
          {error && (
            <div role="alert" className="panel empty critical">
              {error}{" "}
              <button className="link" onClick={() => reload()}>
                重试
              </button>
            </div>
          )}
          {!targetsLoaded && (page === 6 || page === 7 || page === 9) ? (
            !error && <div className="panel empty" role="status">正在加载监测范围…</div>
          ) : (page === 5 || page === 8) && !admin ? (
            <div className="panel empty" role="alert">当前 AiAgent 账号无权管理性能监测。</div>
          ) : page === 8 ? (
            <Settings user={user} update={update} />
          ) : page === 9 ? (
            <DbaView key={projectId} initialDatabase={dbaDatabase} targets={targets} current={id} admin={admin} switchTo={switchTo} />
          ) : page === 7 ? (
            <PeriodView key={projectId + ":" + id}
              targets={targets}
              current={id}
              openHour={(key, start) => {
                switchTo(key);
                setPage(6, start);
              }}
            />
          ) : page === 6 ? (
            <Workbench key={projectId + ":" + id + ":" + hourStart}
              admin={admin}
              hourStart={hourStart}
              target={target}
              targets={targets}
              end={end}
              minutes={minutes}
            />
          ) : page === 5 && admin ? (
            <Setup targets={targets} projects={projects} projectId={projectId} reload={reload} setSampling={setSampling} />
          ) : target && frame && data ? (
            <>
              {page === 0 && (
                <Overview data={data} target={target} go={go} select={seek} />
              )}
              {(page === 0 || page === 1) && (
                <Requests
                  key={page + id}
                  minutes={minutes}
                  frame={frame}
                  host={data.host}
                  target={target}
                  more={page === 0 ? () => go(1) : undefined}
                  diagnose={target.engine === "SQL Server" && target.id !== "demo" ? database => {
                    setDbaDatabase(database);
                    go(9);
                  } : undefined}
                  inspect={inspect}
                />
              )}
              {page === 2 && <Chains frame={frame} inspect={inspect} />}
              {page === 3 && (
                <HostView
                  host={data.host}
                  target={target}
                  points={data.points}
                  select={seek}
                />
              )}
              {page === 4 && (
                <Replay
                  data={data}
                  target={target}
                  minutes={minutes}
                  cursor={cursor}
                  seek={setCursor}
                  go={go}
                />
              )}
              <footer>
                采样时间　{stamp(frame.at)}　·　{target.engine}　·　
                {data.host
                  ? "主机 " +
                    data.host.hostId +
                    "　CPU " +
                    data.host.cpu.toFixed(1) +
                    "%"
                  : "主机指标未接入或已过期"}
              </footer>
            </>
          ) : (
            !error && (
              <div className="panel empty">
                {!target ? <>暂无已接入的数据库实例。{admin && <Link className="link" href={monitorViewPath("instances")}>添加实例</Link>}<Link className="link" href={monitorViewPath("diagnostics")}>导入日志</Link></> : end ? "该时段没有采样，请调整区间" : paused ? "该实例已暂停采集，可通过历史回放查看已有采样。" : "正在等待采样…"}
              </div>
            )
          )}
        </main>
      {selected && target && (
        <Detail
          selection={selected}
          target={target}
          close={() => inspect(undefined)}
        />
      )}
      </div>
  );
}
