import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/performance-monitor-api";

type Login = {
  projectId: number | null;
  address: string;
  port: number;
  username: string;
  password: string;
  certificateHost: string;
  trustServerCertificate: boolean;
};

// Only a change of project or login can trigger discovery. Selecting databases never reconnects.
export function DatabasePicker({ login, id, canReuse, paused, typingSecret, disabled, selected, onChange, error }: {
  login: Login;
  id?: string;
  canReuse: boolean;
  paused: boolean;
  typingSecret: boolean;
  disabled: boolean;
  selected: string[];
  onChange: (names: string[]) => void;
  error?: string;
}) {
  const [search, filter] = useState("");
  const [names, setNames] = useState<string[]>();
  const [message, notify] = useState("");
  const [loading, wait] = useState(false);
  const [manualRequest, retry] = useState(0);
  const ready = !!login.projectId && !!login.address && login.port > 0 && login.port <= 65535 &&
    !!login.username && (!!login.password || canReuse);
  useEffect(() => {
    retry(0);
  }, [login, paused, typingSecret]);
  useEffect(() => {
    setNames(undefined);
    notify("");
    wait(false);
    if (!ready || typingSecret || (paused && !manualRequest)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      wait(true);
      try {
        const items = await api<string[]>("targets/databases" + (id ? "?id=" + encodeURIComponent(id) : ""),
          "POST", { ...login, engine: "SQL Server", name: "", database: "", hostId: "", warn: 30, critical: 120 }, controller.signal);
        if (!controller.signal.aborted) setNames(items);
      } catch (e) {
        if (!controller.signal.aborted) notify((e as Error).message);
      } finally {
        if (!controller.signal.aborted) wait(false);
      }
    }, manualRequest ? 0 : 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [login, ready, id, paused, typingSecret, manualRequest]);

  const term = search.trim().toLowerCase();
  const options = [...new Set([...(names ?? []), ...selected])].filter(n => n.toLowerCase().includes(term));
  const manual = search.trim();
  const canAdd = !!manual && !names?.includes(manual) && !selected.includes(manual);
  const limit = selected.length >= 256;
  return (
    <fieldset className="connection-group db-scope" disabled={disabled}>
      <legend>监测数据库 · 已选 {selected.length}</legend>
      <div className="db-actions">
        <input type="search" aria-label="数据库名" placeholder="搜索数据库，或输入库名手动添加"
          maxLength={128} value={search} disabled={!login.projectId}
          onChange={e => filter(e.target.value)}
          onKeyDown={e => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (canAdd && !limit) { onChange([...selected, manual]); filter(""); }
          }} />
        {canAdd && <button className="button" type="button" disabled={limit} onClick={() => {
          onChange([...selected, manual]); filter("");
        }}>添加库名</button>}
        <button type="button" className="button" disabled={!ready || loading} onClick={() => retry(n => n + 1)}>
          <RefreshCw size={14} />{loading ? "检索中…" : "检索数据库"}
        </button>
      </div>
      <div className="row wrap justify-between text-xs">
        <span className="muted" role="status">
          {!login.projectId ? "请先选择所属项目。" : !ready ? "填写地址和账号密码后自动检索。" :
            paused && !manualRequest ? "采集已暂停，可手动检索。" : typingSecret ? "离开密码框后自动检索。" :
            names ? "可访问 " + names.length + " 个库，首个勾选的库用于连接。" :
            message ? "可手动添加数据库。" : "正在检索可访问的数据库…"}
        </span>
        <span className="row">
          <button type="button" className="link" disabled={!options.length || limit}
            onClick={() => onChange([...new Set([...selected, ...options])].slice(0, 256))}>全选当前</button>
          <button type="button" className="link" disabled={!selected.length} onClick={() => onChange([])}>清空</button>
        </span>
      </div>
      {options.length > 0 && <div className="db-options">
        {options.map(name => (
          <label key={name} className="db-option" title={name}>
            <input type="checkbox" checked={selected.includes(name)} aria-label={name}
              disabled={limit && !selected.includes(name)}
              onChange={e => onChange(e.target.checked ? [...selected, name] : selected.filter(n => n !== name))} />
            <span className="truncate">{name}</span>
            {name === selected[0] && <small>连接库</small>}
          </label>
        ))}
      </div>}
      {limit && <span className="muted">每个实例最多选择 256 个库。</span>}
      {message && <span className="critical" role="alert">{message}</span>}
      {error && <span className="critical" role="alert">{error}</span>}
    </fieldset>
  );
}
