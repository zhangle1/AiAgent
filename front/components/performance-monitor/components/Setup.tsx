import { PrepareReportButton } from "../ReportHandoff";
import { Modal } from "./Account";
import { DatabasePicker } from "./DatabasePicker";
import { SamplingButton } from "./SamplingButton";
import type { MonitorProject } from "@/lib/performance-monitor-types";
import { useState, useEffect, useMemo } from "react";
import { CircleAlert, Database, Plus, Pencil, PlugZap, Trash2 } from "lucide-react";
import { api, MonitorRequestError, type MonitorFailure, Target, Host, time, fixed } from "@/lib/performance-monitor-api";
import { save } from "../lib/diagnostics";
type Probe = {
  name: string;
  at: number;
  checks: { label: string; status: string; detail: string; stage?: string }[];
  markdown: string;
};
const failureTitles: Record<string, string> = {
  validation: "字段校验失败",
  network: "网络连接失败",
  connect: "数据库连接失败",
  tls: "TLS 证书校验失败",
  auth: "数据库登录失败",
  database: "无法打开数据库",
  permissions: "监控账号读取权限不足",
  read: "监控数据读取失败",
  service: "AiAgent 服务请求失败",
};

const invalidProbeId = "探针主机 ID 仅支持英文字母、数字、点、下划线和连字符，最多 64 个字符。未部署探针时可留空。";

const seed = {
  projectId: null as number | null,
  databases: [] as string[],
  name: "",
  engine: "SQL Server",
  address: "",
  port: 1433,
  database: "",
  oracleMode: "SERVICE_NAME",
  certificateHost: "",
  trustServerCertificate: false,
  username: "",
  password: "",
  hostId: "",
  warn: 30,
  critical: 120,
};
export default function Setup({
  targets,
  projects,
  projectId,
  setSampling,
  reload,
}: {
  targets: Target[];
  projects: MonitorProject[];
  projectId: number;
  setSampling: (item: Target) => void;
  reload: (id?: string) => void;
}) {
  const [form, change] = useState(seed);
  const sqlServer = form.engine === "SQL Server";
  const databaseLabel = sqlServer ? "数据库名" : form.oracleMode === "SID" ? "SID" : "服务名";
  const [editing, setEditing] = useState<{
    id: string;
    original: typeof seed;
  }>();
  const [saved, setSaved] = useState("");
  const changedServer =
    editing &&
    (["address", "port", "username", "oracleMode", "certificateHost", "trustServerCertificate"] as const).some(
      (key) => form[key] !== editing.original[key],
    );
  const changedLogin = changedServer || (editing && form.database !== editing.original.database);
  const moveHistory = !!editing?.original.projectId && form.projectId !== editing.original.projectId;
  const { projectId: selectedProject, address, port, username, password, certificateHost, trustServerCertificate } = form;
  const login = useMemo(() => ({
    projectId: selectedProject, address, port, username, password, certificateHost, trustServerCertificate,
  }), [selectedProject, address, port, username, password, certificateHost, trustServerCertificate]);
  const paused = !!editing && !!targets.find(t => t.id === editing.id)?.paused;
  const suffix = editing ? "?id=" + encodeURIComponent(editing.id) : "";
  async function edit(id: string) {
    setBusy(true);
    setProbeError("");
    setProbe(undefined);
    setSaved("");
    setMessage("");
    try {
      const savedForm = await api<typeof seed>("targets/" + id + "/edit");
      const original = {
        ...seed, ...savedForm, certificateHost: savedForm.certificateHost ?? "",
        databases: savedForm.databases ?? (savedForm.engine === "SQL Server" ? [savedForm.database] : []),
      };
      failConnection(null);
      setEditing({ id, original });
      change(original);
      step(true);
      toggle(true);
    } catch (e) {
      setProbeError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const [show, toggle] = useState(false);
  const [details, step] = useState(false);
  const [search, filter] = useState("");
  const engines = ["Oracle", "SQL Server"];
  const matches = engines.filter((e) =>
    e.toLowerCase().includes(search.toLowerCase().trim()),
  );
  const recent = [
    ...new Set(targets.filter((t) => t.id !== "demo").map((t) => t.engine)),
  ];
  function choose(engine: string) {
    if (!show || engine !== form.engine)
      change({ ...seed, engine, projectId: projectId > 0 ? projectId : null, port: engine === "Oracle" ? 1521 : 1433 });
    failConnection(null);
    setMessage("");
    setProbe(undefined);
    setProbeError("");
  }
  function reset() {
    if (busy) return;
    setEditing(undefined);
    setTypingSecret(false);
    failConnection(null);
    toggle(false);
    step(false);
    change(seed);
    filter("");
    setMessage("");
    setProbeError("");
    setProbe(undefined);
  }
  const [busy, setBusy] = useState(false);
  const [typingSecret, setTypingSecret] = useState(false);
  const [message, setMessage] = useState("");
  const [connectionError, failConnection] = useState<MonitorFailure | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [probe, setProbe] = useState<Probe>();
  const [probeError, setProbeError] = useState("");
  function validateForm() {
    failConnection(null);
    setMessage("");
    setProbe(undefined);
    setProbeError("");
    if (sqlServer && !form.databases.length) {
      failConnection({ stage: "validation", message: "请至少勾选或添加一个数据库。", field: "database" });
      return false;
    }
    if (/^[A-Za-z0-9_.-]{0,64}$/.test(form.hostId)) return true;
    failConnection({ stage: "validation", message: invalidProbeId, field: "hostId" });
    return false;
  }

  function showConnectionFailure(error: unknown) {
    failConnection(error instanceof MonitorRequestError ? error.failure : {
      stage: "service",
      message: error instanceof Error ? error.message : "无法完成请求，请稍后重试。",
    });
  }

  async function inspect(id?: string) {
    if (!id && !validateForm()) return;
    setBusy(true);
    setProbeError("");
    setProbe(undefined);
    setMessage("");
    try {
      setProbe(
        await api<Probe>(
          id ? "targets/" + id + "/probe" : "targets/probe" + suffix,
          "POST",
          id ? undefined : form,
        ),
      );
    } catch (error) {
      if (id) setProbeError((error as Error).message);
      else showConnectionFailure(error);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const load = () =>
      api<Host[]>("hosts")
        .then(setHosts)
        .catch(() => setHosts([]));
    load();
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, []);
  function field(
    key: Exclude<keyof typeof seed, "trustServerCertificate" | "projectId" | "databases">,
    label: string,
    { placeholder, hint, wide }: { placeholder?: string; hint?: string; wide?: boolean } = {},
  ) {
    const numeric = typeof seed[key] === "number";
    const hintId = "monitor-connection-" + key + "-hint";
    const errorId = "monitor-connection-" + key + "-error";
    const fieldError = connectionError?.field === key ? connectionError.message : undefined;
    return (
      <label className={wide ? "col-span-full" : undefined}>
        <span>{label}</span>
        <input
          list={key === "hostId" ? "agent-hosts" : undefined}
          required={key !== "hostId" && key !== "certificateHost" && (key !== "password" || !editing || !!changedLogin)}
          placeholder={placeholder}
          disabled={busy}
          type={numeric ? "number" : key === "password" ? "password" : "text"}
          onFocus={() => { if (key === "password") setTypingSecret(true); }}
          onBlur={() => { if (key === "password") setTypingSecret(false); }}
          autoComplete={key === "password" ? "new-password" : "off"}
          min={numeric ? 1 : undefined}
          max={key === "port" ? 65535 : key === "warn" || key === "critical" ? 86400 : undefined}
          maxLength={key === "certificateHost" ? 253 : undefined}
          value={form[key]}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={[hint && !fieldError && hintId, fieldError && errorId].filter(Boolean).join(" ") || undefined}
          onChange={e => change({ ...form, [key]: numeric ? Number(e.target.value) : e.target.value })}
        />
        {hint && !fieldError && <span id={hintId} className="muted">{hint}</span>}
        {fieldError && <span id={errorId} className="critical text-xs">{fieldError}</span>}
      </label>
    );
  }

  async function submit(action: string) {
    if (!validateForm()) return;
    if (action === "update" && moveHistory && !confirm("确认将此实例及全部历史采样转移到新项目？新项目成员将能查看历史 SQL 原文。")) return;
    setBusy(true);
    try {
      const item = await api<Target>(
        "targets/" + action + suffix,
        "POST",
        { ...form, moveHistory },
      );
      if (action === "add" || action === "update") {
        setEditing(undefined);
        setProbeError("");
        toggle(false);
        step(false);
        filter("");
        setProbe(undefined);
        change(seed);
        if (action === "update") {
          setSaved("已更新 " + item.name + "，历史采样已保留");
        }
        reload(item.id);
      } else {
        setMessage("连接、会话可见性和 SQL 明细权限检测通过");
      }
    } catch (error) {
      showConnectionFailure(error);
    } finally {
      setBusy(false);
    }
  }
  const firstCheck = probe?.checks[0];
  const visibleFailure: MonitorFailure | null = connectionError ??
    (firstCheck?.stage ? { stage: firstCheck.stage, message: firstCheck.detail } : null);
  const report = (
    <>
      {" "}
      {probeError && (
        <p className="critical" role="alert">
          {probeError}
        </p>
      )}
      {probe && (
        <section className="panel">
          <div className="panel-head wrap">
            <h2>
              {probe.name} · 探测结果　{time(probe.at)}
            </h2>
            <button
              className="button"
              onClick={() =>
                save(
                  new Blob([probe.markdown], {
                    type: "text/markdown;charset=utf-8",
                  }),
                  "探测报告-" + probe.at + ".md",
                )
              }
            >
              导出 Markdown
            </button>
            <PrepareReportButton load={() => ({ name: "实例探测.md", markdown: probe.markdown })} />
          </div>
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>检查项</th>
                  <th>状态</th>
                  <th>检测结果</th>
                </tr>
              </thead>
              <tbody>
                {probe.checks.map((c) => (
                  <tr key={c.label}>
                    <td>{c.label}</td>
                    <td
                      className={
                        c.status === "通过" ? "text-emerald-700" : "critical"
                      }
                    >
                      {c.status}
                    </td>
                    <td style={{ whiteSpace: "normal", minWidth: 230 }}>
                      {c.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2>实例管理</h2>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => {
              choose(recent[0] || "SQL Server");
              toggle(true);
            }}
          >
            <Plus size={16} />
            添加实例
          </button>
        </div>
        <div className="scroller">
          <table>
            <thead>
              <tr>
                <th>实例名称</th>
                <th>所属项目</th>
                <th>监测范围</th>
                <th>采集状态</th>
                <th>主机 ID</th>
                <th>长请求 / 严重阈值</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {!targets.length && (
                <tr>
                  <td colSpan={7} className="text-center text-slate-500">
                    暂未接入数据库实例
                  </td>
                </tr>
              )}
              {targets.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div className="row">
                      <Database size={16} />
                      {t.name}
                    </div>
                  </td>
                  <td>{t.projectName || "未分配"}</td>
                  <td className="db-summary">
                    <strong>{t.engine}{t.databases?.length ? " · " + t.databases.length + " 个库" : ""}</strong>
                    {t.databases?.length ? <div title={t.databases.join("、")}>{t.databases.join("、")}</div> : null}
                  </td>
                  <td><span className={"state " + (t.paused ? "gray" : "green")}><i />{t.paused ? "已暂停" : "已启用"}</span></td>
                  <td>{t.hostId || "未绑定"}</td>
                  <td>
                    {t.warn} s / {t.critical} s
                  </td>
                  <td>
                    {t.id === "demo" ? (
                      "内置演示"
                    ) : (
                      <div className="row wrap">
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() => edit(t.id)}
                        >
                          <Pencil size={14} />
                          编辑
                        </button>
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() => inspect(t.id)}
                        >
                          <PlugZap size={14} />
                          单次探测
                        </button>
                        <SamplingButton target={t} disabled={busy} onChange={setSampling} />
                        <button
                          className="link critical"
                          disabled={busy}
                          onClick={async () => {
                            if (
                              confirm(
                                "移除实例并停止采集？移除后不能再从页面查看其历史。",
                              )
                            ) {
                              try {
                                await api("targets/" + t.id, "DELETE");
                                setSaved("");
                                reload();
                              } catch {
                                alert("移除失败");
                              }
                            }
                          }}
                        >
                          <Trash2 size={14} />
                          移除
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {saved && (
        <p role="status" className="text-emerald-700">
          {saved}
        </p>
      )}
      {!show && report}
      <section className="panel">
        <div className="panel-head">
          <h2>在线探针</h2>
          <span className="muted">最近 60 秒</span>
        </div>
        {hosts.length ? (
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>主机 ID</th>
                  <th>最近采样</th>
                  <th>CPU</th>
                  <th>可用内存 (GB)</th>
                  <th>磁盘延迟 (ms)</th>
                  <th>接收 / 发送 (Mbps)</th>
                </tr>
              </thead>
              <tbody>
                {hosts.map((h) => (
                  <tr key={h.hostId}>
                    <td>{h.hostId}</td>
                    <td>{time(h.at)}</td>
                    <td>{fixed(h.cpu)}%</td>
                    <td>{fixed(h.availableGb)}</td>
                    <td>{fixed(h.diskMs)}</td>
                    <td>
                      {fixed(h.rx)} / {fixed(h.tx)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-5 pb-5 muted">
            尚未收到主机指标。探针上线后，可在添加实例时选择对应的主机 ID。
          </p>
        )}
      </section>
      {show && (
        <Modal
          title={
            editing
              ? "编辑实例 · " + form.engine
              : details
                ? "连接设置 · " + form.engine
                : "新建连接"
          }
          close={reset}
          large
        >
          {!editing && (
            <div className="wizard-steps">
              <b className={details ? "" : "current"}>1　选择数据库</b>
              <span />
              <b className={details ? "current" : ""}>2　连接设置</b>
            </div>
          )}
          {!details ? (
            <div className="engine-step">
              <input
                type="search"
                placeholder="搜索数据库类型"
                aria-label="搜索数据库类型"
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
              {recent.length > 0 && !search && (
                <div className="row wrap muted">
                  已接入的类型{" "}
                  {recent.map((e) => (
                    <button key={e} className="link" onClick={() => choose(e)}>
                      {e}
                    </button>
                  ))}
                </div>
              )}
              <div className="engines">
                {matches.map((e) => (
                  <button
                    key={e}
                    aria-pressed={form.engine === e}
                    onClick={() => choose(e)}
                    onDoubleClick={() => step(true)}
                  >
                    {e === "Oracle" ? (
                      <i className="oracle-ring" />
                    ) : (
                      <Database size={36} color="#3673d7" />
                    )}
                    <b>{e}</b>
                    <small>默认端口 {e === "Oracle" ? 1521 : 1433}</small>
                  </button>
                ))}
                {!matches.length && (
                  <p className="muted">没有找到匹配的数据库类型</p>
                )}
              </div>
              <div className="row justify-end">
                <button className="button" onClick={reset}>
                  取消
                </button>
                <button
                  className="button primary"
                  disabled={
                    !matches.includes(form.engine) && matches.length !== 1
                  }
                  onClick={() => {
                    if (matches.length === 1) choose(matches[0]);
                    step(true);
                  }}
                >
                  下一步
                </button>
              </div>
            </div>
          ) : (
            <>
              <datalist id="agent-hosts">
                {hosts.map((h) => (
                  <option key={h.hostId} value={h.hostId} />
                ))}
              </datalist>
              <form
                className="setup connection-setup"
                autoComplete="off"
                onChange={() => {
                  setProbe(undefined);
                  setProbeError("");
                  setMessage("");
                  failConnection(null);
                }}
                onSubmit={(e) => {
                  e.preventDefault();
                  submit(editing ? "update" : "add");
                }}
              >
                <fieldset className="connection-group">
                  <legend>实例连接</legend>
                  <div className="connection-fields">
                    <label>
                      <span>所属项目</span>
                      <select required value={form.projectId ?? ""} disabled={busy}
                        onChange={e => change({ ...form, projectId: Number(e.target.value) || null })}>
                        <option value="">{projects.length ? "请选择项目" : "暂无可选项目"}</option>
                        {projects.map(p => <option key={p.id} value={p.id}>{p.display_name || p.name}</option>)}
                      </select>
                      {moveHistory && <span className="warning">保存后历史采样也会转到新项目。</span>}
                      {connectionError?.field === "projectId" && <span className="critical">{connectionError.message}</span>}
                    </label>
                    {field("name", "实例名称", { placeholder: "例如 生产环境只读监测" })}
                    {field("address", "服务器地址")}
                    {field("port", "端口")}
                    {!sqlServer && (
                      <label>
                        连接方式
                        <select disabled={busy} value={form.oracleMode} onChange={e => change({ ...form, oracleMode: e.target.value })}>
                          <option value="SERVICE_NAME">服务名</option>
                          <option value="SID">SID</option>
                        </select>
                      </label>
                    )}
                    {!sqlServer && field("database", databaseLabel, { placeholder: form.oracleMode === "SID" ? "例如 ORCL" : "例如 orcl" })}
                    {!sqlServer && form.database.trim() && form.database.trim().toLowerCase() === form.username.trim().toLowerCase() && (
                      <p className="col-span-full rounded-lg bg-amber-50 px-3 py-2 text-amber-900" role="alert">
                        {databaseLabel}和监控账号相同，请核对连接信息。
                      </p>
                    )}
                  </div>
                </fieldset>
                <fieldset className="connection-group">
                  <legend>账号与安全</legend>
                  <div className="connection-fields">
                    {field("username", "监控账号")}
                    {field("password", "密码", { placeholder: editing ? changedLogin ? "连接信息已变更，请重新输入密码" : "留空则保留原密码" : undefined })}
                    {sqlServer && (
                      <label className="col-span-full">
                        <span className="flex flex-wrap items-center gap-2">
                          <input
                            type="checkbox"
                            checked={form.trustServerCertificate}
                            disabled={busy}
                            aria-describedby="monitor-trust-hint"
                            onChange={e => change({ ...form, trustServerCertificate: e.target.checked })}
                          />
                          信任服务器证书
                          <code>TrustServerCertificate=true</code>
                        </span>
                        <span id="monitor-trust-hint" className="muted">
                          勾选后仍加密传输，但跳过证书链和主机名校验。仅在确认服务器可信时使用。
                        </span>
                      </label>
                    )}
                    {sqlServer && !form.trustServerCertificate && field("certificateHost", "证书主机名（选填）", {
                      wide: true,
                      placeholder: "例如 sql01.example.com",
                      hint: "默认使用系统信任的 TLS 证书。使用 IP 或别名时，可填写证书上的 DNS 名称。",
                    })}
                    <p className="muted col-span-full">
                      {sqlServer ? "建议使用仅具备监控读取权限的账号。" : "监控账号需能读取 V$SESSION 和 V$SQL。"}
                    </p>
                  </div>
                </fieldset>
                {sqlServer && <DatabasePicker
                  login={login} id={editing?.id} canReuse={!!editing && !changedServer}
                  paused={paused} typingSecret={typingSecret} disabled={busy} selected={form.databases}
                  error={connectionError?.field === "database" ? connectionError.message : undefined}
                  onChange={databases => {
                    change({ ...form, databases, database: databases[0] ?? "" });
                    failConnection(null);
                    setMessage("");
                    setProbe(undefined);
                  }}
                />}
                <fieldset className="connection-group">
                  <legend>监测设置</legend>
                  <div className="connection-fields">
                    {field("hostId", "探针主机 ID（选填）", { wide: true, placeholder: "未部署探针时可留空", hint: "可从在线探针中选择。手动输入时仅支持英文字母、数字、点、下划线和连字符。" })}
                    {field("warn", "长请求阈值（秒）")}
                    {field("critical", "严重阈值（秒）")}
                  </div>
                </fieldset>
                {visibleFailure && (
                  <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-red-900">
                    <CircleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                      <strong>{failureTitles[visibleFailure.stage] ?? "检测失败"}</strong>
                      <p>{visibleFailure.field && !["engine", "oracleMode"].includes(visibleFailure.field)
                        ? "请查看上方标红的字段。" : visibleFailure.message}</p>
                    </div>
                  </div>
                )}
                {message && <p role="status" className="text-emerald-700">{message}</p>}
                {paused && <p className="muted">采集已暂停。测试、探测和保存仅验证本次连接，保存后仍保持暂停。</p>}
                <div className="row wrap col-span-full connection-actions">
                  {!editing && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => step(false)}
                    >
                      上一步
                    </button>
                  )}
                  <button
                    disabled={busy}
                    className="button"
                    type="button"
                    onClick={e => { if (e.currentTarget.form?.reportValidity()) void submit("test"); }}
                  >
                    <PlugZap size={16} />
                    测试连接
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    onClick={e => { if (e.currentTarget.form?.reportValidity()) void inspect(); }}
                  >
                    探测并生成报告
                  </button>
                  <button disabled={busy} className="button primary">
                    {busy ? "检测中…" : editing ? "验证并保存" : "验证并接入"}
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={reset}
                  >
                    取消
                  </button>
                </div>
              </form>
              {report}
            </>
          )}
        </Modal>
      )}
    </>
  );
}
