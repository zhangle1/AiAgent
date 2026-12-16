"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Link2, Plus, Users, X } from "lucide-react";
import { botClientId, bots } from "@/lib/bot-api";
import type { BotLibrary, BotRoom, BotSelection, BotTemplate } from "@/lib/bot-types";
import type { CodeProject } from "@/lib/code-repository-types";
import { BotAvatar } from "./BotAvatar";
import { GroupFields } from "./BotGroupSettings";
import { BotTemplates } from "./BotTemplates";
import { BotModelPicker, selection, useBotModels } from "./BotModelPicker";

const field = "mt-1.5 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100";
const action = "flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 sm:text-sm";
type Mode = "gallery" | "group" | "bot" | "link";

export function CreateBot({ projects, library, initialProject, initialTemplate, close, created }: {
  projects: CodeProject[]; library: BotLibrary; initialProject: number; initialTemplate?: string;
  close: () => void; created: (room: BotRoom) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [project, setProject] = useState(projects.find(p => p.id === initialProject)?.id || projects[0]?.id || 0);
  const [mode, setMode] = useState<Mode>("gallery");
  const [template, setTemplate] = useState<BotTemplate>();
  const [link, setLink] = useState("");
  const source = useBotModels();
  const [picked, setPicked] = useState<BotSelection>();
  const selected = picked || selection(source.catalog?.models[0]);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [settings, setSettings] = useState<import("@/lib/bot-types").BotGroupSettings>({ members: [], replyTo: "none" });
  const { members, replyTo } = settings;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef({ payload: "", key: "" });
  const choices = library.rooms.filter(r => r.projectId === project && r.template !== "group");
  const group = mode === "group";
  const gallery = mode === "gallery";
  const blank = library.templates.find(t => t.id === "blank-v1")!;
  useEffect(() => {
    if (!project && projects.length) setProject(projects[0].id);
  }, [project, projects]);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function go(next: Mode, item?: BotTemplate) {
    setError("");
    setMode(next);
    if (next === "group") { setName(""); setSettings({ members: [], replyTo: "none" }); }
    if (item) {
      setTemplate(item);
      setName(item.id === "blank-v1" ? "" : item.name.replace(/\s+/g, ""));
      setRole(item.id === "blank-v1" ? "" : item.role);
    }
  }
  function fromLink() {
    try {
      const url = new URL(link.trim(), location.origin);
      const item = library.templates.find(t => t.id === url.searchParams.get("botTemplate"));
      if (url.origin === location.origin && url.pathname === "/chat" && item) { go("bot", item); return; }
    } catch { /* Only local built-in template links are accepted. */ }
    setError("无法识别该链接，请粘贴本站模板详情中复制的链接。");
  }
  async function submit() {
    if (mode === "link") { fromLink(); return; }
    if (busy || (!group && !template)) return;
    const input = { projectId: project, template: group ? "group" : template!.id, name: name.trim(),
      model: group ? "" : selected.model, effort: group ? null : selected.effort, role: group ? "" : role, members: group ? members : [], replyTo: group ? replyTo : undefined, people: group ? settings.people : undefined };
    const payload = JSON.stringify(input);
    if (attempt.current.payload !== payload) attempt.current = { payload, key: botClientId() };
    setBusy(true); setError("");
    try { created(await bots.create({ ...input, clientId: attempt.current.key })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const canSubmit = mode === "link" ? !!link.trim() : project && name.trim() && (group
    ? members.length >= 1 && members.length <= 8 : role.trim() && source.catalog?.models.some(m => m.id === selected.model));
  return <dialog ref={dialog} aria-label="创建 Bot 或群组" onCancel={close}
    className={"m-auto max-h-[94dvh] max-w-[96vw] overflow-hidden rounded-2xl bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-950/35 " + (gallery ? "h-[min(780px,92dvh)] w-[1080px]" : "w-[560px]")}>
    <div className={"flex max-h-[94dvh] min-h-0 flex-col " + (gallery ? "h-full" : "")}>
      <header className="flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-200 px-3 py-3 sm:px-5">
        {!gallery && <button aria-label="返回模板库" className={action} onClick={() => go("gallery")}><ArrowLeft size={17}/></button>}
        <h2 className="mr-auto pl-1 text-base font-semibold">{gallery ? "Bot 模板" : group ? "新建群组" : mode === "link" ? "从链接创建" : "创建 Bot"}</h2>
        {gallery && <div className="order-last flex w-full items-center justify-between gap-1 sm:order-none sm:w-auto">
          <button className={action} onClick={() => go("link")}><Link2 size={15}/>从链接创建</button>
          <button className={action} onClick={() => go("group")}><Users size={15}/>新建群组</button>
          <button className={action + " border border-slate-200 shadow-sm"} onClick={() => go("bot", blank)}><Plus size={15}/>空白 Bot</button>
        </div>}
        <button onClick={close} aria-label="关闭" className={action + " ml-2"}><X size={17}/></button>
      </header>
      {gallery ? <BotTemplates items={library.templates} initial={template?.id || initialTemplate} choose={item => go("bot", item)}/> :
        <form className="flex min-h-0 flex-col" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="workspace-scroll min-h-0 space-y-4 overflow-y-auto p-5 text-xs text-slate-600">
            {mode === "link" ? <label className="block">本站模板链接<input className={field} autoFocus value={link} onChange={e => setLink(e.target.value)} placeholder="粘贴从模板详情复制的链接"/></label> : <>
              {!group && template && <div className="flex items-center gap-3"><BotAvatar template={template.id}/><div><p className="text-sm font-medium text-slate-800">{template.name}</p><p className="mt-0.5">{template.summary}</p></div></div>}
              <div className="grid gap-3 sm:grid-cols-2">
                <label>所属项目<select className={field} value={project} onChange={e => { setProject(Number(e.target.value)); setSettings({ members: [], replyTo: "none" }); }}>{projects.map(p => <option key={p.id} value={p.id}>{p.display_name}</option>)}</select></label>
                <label>{group ? "群组名称" : "Bot 名称"}<input className={field} required autoFocus maxLength={32} placeholder="名称不含空格" value={name} onChange={e => setName(e.target.value)}/></label>
              </div>
              {!projects.length && <p>请先创建或加入项目。</p>}
              {group ? <GroupFields project={project} choices={choices} value={settings} change={setSettings}/> : <>
                <BotModelPicker source={source} value={selected} change={setPicked}/>
                <label className="block">职责 · SOUL.md<textarea required maxLength={4000} className={field + " leading-6"} rows={6} placeholder="写下职责、要检查的内容和输出要求…" value={role} onChange={e => setRole(e.target.value)}/></label>
              </>}
            </>}
            {error && <p role="alert" className="text-red-600">{error}</p>}
          </div>
          <div className="flex shrink-0 justify-end gap-4 border-t px-5 py-3 text-sm">
            <button type="button" onClick={close}>取消</button>
            <button disabled={busy || !canSubmit} className="rounded-lg bg-blue-600 px-4 py-2 text-white disabled:opacity-40">{busy ? "创建中…" : group ? "创建群组" : mode === "link" ? "继续" : "创建 Bot"}</button>
          </div>
        </form>}
    </div>
  </dialog>;
}
