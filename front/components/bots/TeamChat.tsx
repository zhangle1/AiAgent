"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, MessagesSquare, Plus, Search, Users, X } from "lucide-react";
import { bots, botClientId, botRefresh, botTime } from "@/lib/bot-api";
import type { BotContact, BotDirectory, BotGroupSettings, BotRoom } from "@/lib/bot-types";
import { GroupFields } from "./BotGroupSettings";
import { useTeam } from "./TeamProvider";

const Chat = dynamic(() => import("./BotWorkspace").then(m => m.BotWorkspace), {
  ssr: false, loading: () => <p className="p-6 text-sm text-slate-500">正在打开会话…</p>,
});

function timeLabel(value: string) {
  const day = (t: Date) => t.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
  const then = new Date(value);
  if (day(then) === day(new Date())) return botTime(value);
  if (day(then) === day(new Date(Date.now() - 86400000))) return "昨天";
  return then.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric", timeZone: "Asia/Shanghai" });
}

function activity(contact: BotContact) {
  const state = contact.online ? "在线" : "离线";
  return contact.sessions ? state + " · " + contact.activeProjects.join("、") + " · " + contact.sessions + " 个运行会话" : state;
}

function messagePreview(text: string) {
  return text.replace(/\*\*|~~|`/g, "").replace(/\s+/g, " ").trim();
}

function Face({ contact, unread }: { contact?: BotContact; unread?: boolean }) {
  return <span className={"relative grid size-11 shrink-0 place-items-center rounded-xl text-base font-medium " +
      (contact ? "bg-violet-100 text-violet-700" : "bg-blue-100 text-blue-700")}>
    {contact ? contact.name.slice(0,1) : <Users size={21}/>}
    {contact && <span className={"absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-white " +
      (contact.online ? "bg-emerald-500" : "bg-slate-300")}/>}
    {unread && <span role="status" aria-label="未读" className="absolute -right-1 -top-1 size-2.5 rounded-full bg-red-500 ring-2 ring-white"/>}
  </span>;
}

export function TeamChat() {
  const { directory, connected, loaded, error, refresh, upsert } = useTeam();
  const [search, setSearch] = useState("");
  const [selected, select] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [chooser, setChooser] = useState<BotContact>();
  const contacts = useMemo(() => new Map(directory.contacts.map(p => [p.id, p])), [directory.contacts]);
  const projects = useMemo(() => new Map(directory.projects.map(p => [p.id, p.name])), [directory.projects]);
  const ordered = useMemo(() => [...directory.rooms].sort((a,b) =>
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.version - a.version || a.id.localeCompare(b.id)), [directory.rooms]);
  const current = ordered.find(r => r.id === selected);
  const peer = current?.direct ? contacts.get(current.people[0]) : undefined;
  const key = search.trim().toLowerCase();
  const match = (...items: (string | undefined)[]) => !key || items.some(s => s?.toLowerCase().includes(key));
  const rooms = ordered.filter(r => match(r.name, r.preview, projects.get(r.projectId)));
  const activePairs = new Set(ordered.filter(r => r.direct).map(r => r.people[0] + ":" + r.projectId));
  const others = directory.contacts.filter(c =>
    c.projects.some(id => !activePairs.has(c.id + ":" + id)) && match(c.name, ...c.projects.map(id => projects.get(id))));
  const firstVisit = useRef(true);

  useEffect(() => {
    if (!loaded) return;
    if (firstVisit.current) {
      firstVisit.current = false;
      if (window.matchMedia("(min-width: 768px)").matches && ordered.length) select(ordered[0].id);
    } else if (selected && !current) {
      select("");
      setDrafts(d => { const next = { ...d }; delete next[selected]; return next; });
    }
  }, [loaded, current, ordered, selected]);

  function enter(room: BotRoom) {
    upsert(room);
    select(room.id);
    setCreating(false); setChooser(undefined); setProblem("");
  }
  async function direct(person: BotContact, projectId?: number) {
    if (projectId === undefined && person.projects.length > 1) { setChooser(person); return; }
    setBusy(true); setProblem("");
    try { enter(await bots.direct(person.id, projectId ?? person.projects[0])); }
    catch (e) { setProblem((e as Error).message); }
    finally { setBusy(false); }
  }

  return <div className="flex min-h-0 min-w-0 flex-1 bg-white text-slate-800">
    <section aria-label="团队会话列表" className={"min-h-0 w-full shrink-0 flex-col border-r border-slate-200 bg-[#f8f9fc] md:flex md:w-[clamp(256px,22vw,300px)] " +
        (current ? "hidden" : "flex")}>
      <header className="flex shrink-0 items-center gap-2 px-3 py-3.5">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg bg-slate-200/60 px-3 text-sm text-slate-500 ring-blue-300 focus-within:bg-white focus-within:ring-2">
          <Search size={15} className="shrink-0"/>
          <input type="search" aria-label="搜索团队会话" placeholder="搜索群组、联系人、消息" value={search}
            onChange={e => setSearch(e.target.value)} className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-800 outline-none"/>
        </label>
        <button aria-label="新建团队群组" title="新建群组" disabled={!directory.projects.length} onClick={() => setCreating(true)}
          className="grid size-9 shrink-0 place-items-center rounded-lg border bg-white text-slate-600 hover:border-blue-200 hover:text-blue-600 disabled:opacity-40"><Plus size={18}/></button>
      </header>
      {!connected && loaded && <p role="status" className="px-4 pb-2 text-xs text-amber-700">正在重连，暂时定时同步</p>}
      {(error || problem) && <p role="alert" className="px-4 pb-3 text-xs text-red-600">{problem || error} <button className="underline" onClick={refresh}>刷新</button></p>}
      <div className="workspace-scroll min-h-0 flex-1 overflow-y-auto pb-4">
        {!loaded && !error && <p className="px-4 py-2 text-sm text-slate-500">正在同步会话…</p>}
        {loaded && rooms.map(r => {
          const person = r.direct ? contacts.get(r.people[0]) : undefined;
          const project = projects.get(r.projectId);
          const description = messagePreview(r.preview) || (r.direct ? "开始聊天" : (r.people.length + 1) + " 人 · " + r.members.length + " 个 Bot");
          return <button key={r.id} aria-current={selected === r.id ? "true" : undefined} aria-label={r.name + " · " + project}
            onClick={() => { select(r.id); setProblem(""); }} className="flex w-full items-center gap-3 border-l-[3px] border-transparent py-3 pl-3 pr-4 text-left hover:bg-slate-100 aria-[current=true]:border-blue-600 aria-[current=true]:bg-blue-100/80">
            <Face contact={person} unread={r.unread}/>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold">{r.name}</span>
                <time className="ml-auto shrink-0 text-[11px] text-slate-500">{timeLabel(r.updatedAt)}</time>
              </span>
              <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs">
                <span className="max-w-[35%] shrink-0 truncate text-slate-500">{project}</span>
                <span title={description} className="truncate text-slate-500">{description}</span>
              </span>
              {!!person?.sessions && <span className="mt-1 block truncate text-xs text-emerald-700" title={activity(person)}>{activity(person)}</span>}
            </span>
          </button>;
        })}
        {loaded && others.length > 0 && <h2 className="mx-4 mb-1 mt-2 border-t border-slate-200 pt-3 text-xs font-medium text-slate-500">联系人</h2>}
        {loaded && others.map(p => <button key={p.id} disabled={busy} onClick={() => void direct(p)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-100">
          <Face contact={p}/>
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{p.name}</span>
            <span title={activity(p)} className={"mt-1 block truncate text-xs " + (p.online || p.sessions ? "text-emerald-700" : "text-slate-500")}>{activity(p)}</span></span>
        </button>)}
        {loaded && !rooms.length && !others.length && <p className="p-6 text-center text-sm text-slate-500">{key ? "没有匹配的会话或联系人" : "暂无会话，点击右上角 ＋ 创建群组"}</p>}
      </div>
    </section>
    <section aria-label="团队会话" aria-busy={busy} inert={busy} className={"min-h-0 min-w-0 flex-1 aria-busy:opacity-50 " + (current ? "block" : "hidden md:block")}>
      {current ? <Chat compact key={current.id} id={current.id} onBack={() => select("")}
        presence={peer ? activity(peer) : undefined}
        draft={drafts[current.id] ?? ""} setDraft={value => setDrafts(prev => ({ ...prev, [current.id]: value }))}/> :
        <div className="flex h-full flex-col items-center justify-center gap-3 bg-slate-50 text-sm text-slate-500">
          <MessagesSquare size={38} strokeWidth={1.4} className="text-slate-400"/>选择群组或联系人开始聊天
        </div>}
    </section>
    {(creating || chooser) && <TeamDialog title={creating ? "新建群组" : "与 " + chooser?.name + " 聊天"} close={() => { setCreating(false); setChooser(undefined); }}>
      {creating ? <NewGroup directory={directory} enter={r => { enter(r); botRefresh(); }}/> :
        chooser && <div className="space-y-2 overflow-auto p-4 text-sm">
          <p className="text-xs text-slate-500">选择共同项目，分别保存聊天记录</p>
          {directory.projects.filter(p => chooser.projects.includes(p.id)).map(p => <button disabled={busy} key={p.id}
            onClick={() => void direct(chooser, p.id)} className="flex w-full items-center justify-between rounded-xl bg-slate-50 p-3 hover:bg-blue-50">{p.name}<ChevronRight size={15}/></button>)}
          {problem && <p role="alert" className="text-red-600">{problem}</p>}
        </div>}
    </TeamDialog>}
  </div>;
}

function TeamDialog({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} onCancel={close} aria-label={title} className="m-auto w-[500px] max-w-[94vw] overflow-hidden rounded-2xl border bg-white shadow-xl backdrop:bg-black/30">
    <div className="flex max-h-[88dvh] flex-col">
      <header className="flex items-center justify-between border-b px-4 py-3 text-sm font-semibold">{title}<button aria-label="关闭" onClick={close}><X size={17}/></button></header>
      {children}
    </div>
  </dialog>;
}

function NewGroup({ directory, enter }: { directory: BotDirectory; enter: (r: BotRoom) => void }) {
  const [project, setProject] = useState(directory.projects[0].id);
  const [name, setName] = useState("");
  const [settings, setSettings] = useState<BotGroupSettings>({ members: [], people: [], replyTo: "none" });
  const [rooms, setRooms] = useState<BotRoom[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef({ fingerprint: "", key: "" });
  useEffect(() => { void bots.library().then(d => setRooms(d.rooms)).catch(e => setError(e.message)); }, []);
  async function create() {
    const payload = { projectId: project, name: name.trim(), template: "group", model: "", effort: null, role: "", ...settings };
    const fingerprint = JSON.stringify(payload);
    if (request.current.fingerprint !== fingerprint) request.current = { fingerprint, key: botClientId() };
    setBusy(true);
    try { enter(await bots.create({ ...payload, clientId: request.current.key })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="workspace-scroll space-y-4 overflow-y-auto p-4 text-xs">
    <select aria-label="群所属项目" value={project} onChange={e => { setProject(Number(e.target.value)); setSettings({ members: [], people: [], replyTo: "none" }); }}
      className="w-full rounded-xl border p-3 text-sm">{directory.projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select>
    <input aria-label="群组名称" placeholder="群组名称" value={name} onChange={e => setName(e.target.value)} maxLength={32} className="w-full rounded-xl border p-3 text-sm"/>
    <GroupFields project={project} choices={rooms.filter(r => r.projectId === project && r.template !== "group")} value={settings} change={setSettings}/>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button onClick={() => void create()} disabled={busy || !settings.members.length || !name.trim()} className="w-full rounded-xl bg-blue-600 p-3 text-sm text-white disabled:opacity-40">创建群组</button>
  </div>;
}
