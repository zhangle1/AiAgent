"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, House, Plus, Search, Users } from "lucide-react";
import { bots, botTime } from "@/lib/bot-api";
import type { BotLibrary, BotRoom } from "@/lib/bot-types";
import type { CodeProject } from "@/lib/code-repository-types";
import { CreateBot } from "./CreateBot";
import { BotMenu, type BotMenuTarget } from "./BotMenu";
import { useTeam } from "./TeamProvider";
import { BotAvatar } from "./BotAvatar";

type Props = { projects: CodeProject[]; onNavigate: () => void };
export function BotSidebar({ projects, onNavigate }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const active = params.get("botRoom");
  const [library, setLibrary] = useState<BotLibrary>();
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(active);
  const [menu, setMenu] = useState<BotMenuTarget>();
  const [creating, setCreating] = useState(false);
  const linked = params.get("botTemplate");
  const linkedTemplate = library?.templates.find(t => t.id === linked);
  function closeCreator() {
    setCreating(false);
    if (linked) router.replace("/chat");
  }
  const [search, setSearch] = useState<string | null>(null);

  useEffect(() => {
    let version = 0;
    async function refresh() {
      const request = ++version;
      try {
        const value = await bots.library();
        if (!Array.isArray(value?.rooms) || !Array.isArray(value?.templates)) throw new Error("Bot 列表格式异常");
        if (request === version) { setLibrary(value); setFailed(false); }
      } catch { if (request === version) setFailed(true); }
    }
    void refresh();
    window.addEventListener("aiagent:bots-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => { version++; window.removeEventListener("aiagent:bots-changed", refresh); window.removeEventListener("focus", refresh); };
  }, []);
  useEffect(() => { setExpanded(active); }, [active]);
  function open(room: BotRoom, settings = false) {
    setExpanded(room.id);
    onNavigate();
    if (!settings && room.id === active && !params.get("tab") && !params.has("settings")) {
      document.getElementById("bot-chat-draft")?.focus({ preventScroll: true });
      return;
    }
    router.push("/chat?botRoom=" + room.id + (settings ? "&settings=1" : ""), { scroll: false });
  }
  const { directory } = useTeam();
  const teamRooms = useMemo(() => new Map(directory.rooms.map(r => [r.id, r])), [directory.rooms]);
  const rooms = (library?.rooms || []).map(r => teamRooms.get(r.id) ?? r);
  const visible = rooms.filter(r => r.name.toLowerCase().includes(search?.toLowerCase().trim() || ""));
  return <section aria-label="Bots" className="border-b border-slate-200 pb-2">
    <div className="flex items-center gap-1 px-2 text-slate-500">
      <h3 className="mr-auto text-xs font-semibold">Bots</h3>
      <button aria-label="搜索 Bot" className="rounded-md p-1 hover:bg-slate-200" onClick={() => setSearch(search === null ? "" : null)}><Search size={15}/></button>
      <button aria-label="创建 Bot 或群组" title="创建 Bot 或群组" disabled={!library?.templates?.length || failed} className="rounded-md p-1 hover:bg-slate-200 disabled:opacity-40" onClick={() => setCreating(true)}><Plus size={16}/></button>
    </div>
    {search !== null && <input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索 Bot 或群组" className="my-1 w-full rounded-lg border px-2 py-1.5 text-xs" />}
    <div className="workspace-scroll max-h-[32dvh] overflow-auto">
      {failed ? <button className="px-2 py-1 text-xs text-amber-700" onClick={() => window.dispatchEvent(new Event("aiagent:bots-changed"))}>Bot 加载失败，点击重试</button>
        : library && !visible.length && <button onClick={() => setCreating(true)} className="flex items-center gap-1 px-2 py-1.5 text-xs text-slate-500 hover:text-blue-700"><Plus size={13}/>{rooms.length ? "没有匹配项，创建 Bot" : "从模板创建 Bot"}</button>}
      {visible.map(room => {
        const group = room.template === "group";
        const members = room.members.map(id => rooms.find(r => r.id === id));
        return <div key={room.id}>
          <div onContextMenu={event => {
            if (group) return;
            event.preventDefault();
            setMenu({ room, x: event.clientX, y: event.clientY });
          }} className={"mt-1 flex items-center rounded-xl pl-1.5 " + (active === room.id ? "bg-slate-200/80" : "hover:bg-slate-100")}>
            <button className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left" aria-label={room.name} aria-haspopup={group ? undefined : "dialog"} onClick={() => open(room)}>
              <BotAvatar template={room.template} members={members.map(m => m?.template || "")}/>
              <span className="min-w-0 flex-1 text-xs">
                <span className="flex items-center gap-1">{room.unread && <span aria-label="未读" className="size-2 shrink-0 rounded-full bg-red-500"/>}<strong className="truncate font-medium text-slate-800">{room.name}</strong><span className="ml-auto text-[10px] text-slate-500">{botTime(room.updatedAt)}</span></span>
                <span className="mt-0.5 block truncate text-slate-500">{!group && !room.enabled && <span className="mr-1 text-amber-700">已暂停</span>}{room.preview || members.map(m => m?.name).join("、")}</span>
              </span>
            </button>
            <button className="p-1 text-slate-500" aria-label={"展开 " + room.name} aria-expanded={expanded === room.id} onClick={() => setExpanded(expanded === room.id ? null : room.id)}><ChevronDown size={14} className={expanded === room.id ? "" : "-rotate-90"}/></button>
          </div>
          {expanded === room.id && <button onClick={() => open(room)} aria-current={active === room.id && !params.get("tab") ? "page" : undefined} className="aria-[current=page]:bg-blue-50 aria-[current=page]:text-blue-700 ml-6 flex w-[calc(100%-1.5rem)] items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-200">{group ? <Users size={13}/> : <House size={13}/>}{group ? "群聊" : "主聊天"}</button>}
        </div>;
      })}
    </div>
    {menu && createPortal(<BotMenu target={menu} close={() => setMenu(undefined)}
      settings={() => { setMenu(undefined); open(menu.room, true); }}/>, document.body)}
    {(creating || linkedTemplate) && library?.templates?.length ? createPortal(<CreateBot projects={projects} library={library} initialTemplate={linkedTemplate?.id}
      initialProject={rooms.find(r => r.id === active)?.projectId || Number(params.get("project"))}
      close={closeCreator} created={room => {
        setLibrary({ ...library, rooms: [room, ...rooms.filter(r => r.id !== room.id)] });
        setCreating(false); setSearch(null); open(room);
      }}/>, document.body) : null}
  </section>;
}
