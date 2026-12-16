"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowDown, ArrowUp, CornerDownLeft, Folder, ChevronRight, LoaderCircle, Menu, Settings2, Radar, Square, Users } from "lucide-react";
import { botClientId, botRefresh, bots, botTime, BotRequestError } from "@/lib/bot-api";
import { GroupDialog } from "./BotGroupSettings";
import { teamFrame, useTeam } from "./TeamProvider";
import type { BotDetail, BotMessage, TeamEvent } from "@/lib/bot-types";
import { MessageBubble } from "@/components/chat/KnowledgeChatHome";
import { ChatMessageNavigation } from "@/components/chat/ChatMessageNavigation";
import { chatSurface, nearChatBottom, submitChatOnEnter } from "@/components/chat/ChatSurface";
import { useBotAttachments } from "./BotAttachments";
import { BotAvatar } from "./BotAvatar";
import { BotSettingsPanel } from "./BotSettingsPanel";
import { BotFiles } from "./BotFiles";
import { BotChatModel, modelLabel, useBotModels } from "./BotModelPicker";

const status = { sent: "", queued: "排队中", running: "正在回复", stopping: "停止中", stopped: "已停止", failed: "回复失败", uncertain: "执行中断，结果待核对", completed: "" };
const pending = (m: BotMessage) => ["queued", "running", "stopping"].includes(m.state);
const menu = <button aria-label="打开侧栏" onClick={() => window.dispatchEvent(new Event("aiagent:mobile-drawer-toggle"))} className="p-1 lg:hidden"><Menu size={20}/></button>;

export function BotWorkspace({ id, draft, setDraft, compact = false, onBack, presence }: {
  compact?: boolean; onBack?: () => void; presence?: string;
  id: string; draft: string; setDraft: (value: string) => void;
}) {
  const { connected, markRead, open } = useTeam();
  const visible = !compact || open;
  const params = useSearchParams();
  const router = useRouter();
  const [data, setData] = useState<BotDetail>();
  const [older, setOlder] = useState<BotMessage[]>([]);
  const [more, setMore] = useState<boolean>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [roster, setRoster] = useState(false);
  const source = useBotModels();
  const attempt = useRef({ body: "", key: "" });
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const request = useRef(0);
  const group = data?.room.template === "group";
  const settings = !compact && !group && params.get("settings") === "1";
  const [selectedFile, setSelectedFile] = useState<string>();
  useEffect(() => { if (settings) setSelectedFile(undefined); }, [settings]);
  const requestedTab = params.get("tab");
  const tab = !compact && !group && (requestedTab === "files" || requestedTab === "home") ? requestedTab : "chat";
  const attachments = useBotAttachments(busy, tab === "chat");
  const [target, setTarget] = useState("");
  const select = (next: string) => router.replace("/chat?botRoom=" + id + (next === "chat" ? "" : "&tab=" + next), { scroll: false });
  const refresh = useCallback(async () => {
    const number = ++request.current;
    try {
      const result = await bots.detail(id);
      if (number !== request.current) return;
      setData(result);
      setError("");
      if (result.room.template !== "group" && !result.messages.some(pending)) botRefresh();
    } catch (e) {
      if (number === request.current) {
        if (e instanceof BotRequestError && [401, 403, 404].includes(e.status)) {
          setData(undefined); setOlder([]); setMore(undefined);
        }
        setError((e as Error).message);
      }
    }
  }, [id]);
  useEffect(() => {
    if (!visible) return;
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("aiagent:bot-configured", refresh);
    return () => { ++request.current; window.removeEventListener("aiagent:bot-configured", refresh); window.removeEventListener("focus", refresh); };
  }, [refresh, visible]);
  useEffect(() => {
    if (!visible || !group || !data?.room.unread || away) return;
    const read = () => { if (!document.hidden && follow.current) markRead(data.room); };
    const timer = window.setTimeout(read, 200);
    document.addEventListener("visibilitychange", read);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", read); };
  }, [data?.room, group, away, markRead, visible]);

  useEffect(() => {
    if (!visible || (data && !group)) return;
    let timer = 0;
    const update = (event: Event) => {
      const { kind, id: roomId } = (event as CustomEvent<TeamEvent>).detail;
      if (kind !== "ready" && (roomId !== id || kind !== "room")) return;
      if (!timer) timer = window.setTimeout(() => { timer = 0; void refresh(); }, 40);
    };
    window.addEventListener(teamFrame, update);
    return () => { window.removeEventListener(teamFrame, update); window.clearTimeout(timer); };
  }, [id, refresh, group, !!data, visible]);

  useEffect(() => {
    const active = data?.messages.filter(pending) ?? [];
    if (!visible || !data || (!active.length && !group)) return;
    let disposed = false;
    let timer = 0;
    let fetching = false, again = false;
    async function poll() {
      if (fetching) { again = true; return; }
      fetching = true;
      const version = request.current;
      try {
        const live = group ? await bots.live(id) : undefined;
        const rows = live?.rows ?? await bots.progress(id);
        if (disposed || version !== request.current) return;
        if (live && (live.latest !== (data?.messages.at(-1)?.id ?? 0) || live.revision !== data?.room.revision)) {
          await refresh();
          return;
        }
        if (!active.length && !rows.length) { if (!connected) timer = window.setTimeout(poll, document.hidden ? 10000 : 3000); return; }
        const updates = new Map(rows.map(row => [row.id, row]));
        if (active.length !== rows.length || active.some(m => !updates.has(m.id))) {
          await refresh();
          return;
        }
        setData(prev => prev && ({ ...prev, messages: prev.messages.map(m => {
          const row = updates.get(m.id);
          return row && pending(m) ? { ...m, ...row } : m;
        }) }));
      } catch (e) {
        if (disposed || version !== request.current) return;
        if (e instanceof BotRequestError && [401, 403, 404].includes(e.status)) await refresh();
        else timer = window.setTimeout(poll, 2000);
      } finally {
        fetching = false;
        if (!disposed && again) {
          again = false; window.clearTimeout(timer); timer = window.setTimeout(poll, 80);
        }
      }
    }
    function progress(event: Event) {
      const frame = (event as CustomEvent<TeamEvent>).detail;
      if (frame.kind === "progress" && frame.id === id) void poll();
    }
    if (group && connected) window.addEventListener(teamFrame, progress);
    else timer = window.setTimeout(poll, document.hidden ? 5000 : active.length ? 480 : 3000);
    return () => { disposed = true; window.clearTimeout(timer); window.removeEventListener(teamFrame, progress); };
  }, [id, data, refresh, group, connected, visible]);
  const last = data?.messages.at(-1);
  const messages = useMemo(() => data
    ? [...older.filter(m => m.id < (data.messages[0]?.id ?? Infinity)), ...data.messages] : [], [older, data]);
  const rows = useMemo(() => messages.map(m => ({
    id: String(m.id), role: m.botId ? "assistant" as const : "user" as const,
    attachments: m.attachments?.images.map(img => ({ ...img, previewUrl: bots.image(id, m.id, img.id) })),
    documentAttachments: m.attachments?.files,
    content: m.body, trace: m.trace, timestamp: Date.parse(m.createdAt),
    model: m.model && modelLabel(m.model, m.effort, source.catalog),
    status: pending(m) ? "streaming" as const : "done" as const,
  })), [id, messages, source.catalog]);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
  }, [draft, tab, !!data]);
  useLayoutEffect(() => { follow.current = true; setAway(false); }, [tab]);
  useLayoutEffect(() => {
    const node = history.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [messages, tab]);
  useLayoutEffect(() => {
    const node = history.current;
    if (!node || !compact || !visible) return;
    const settle = () => { if (follow.current) node.scrollTop = node.scrollHeight; };
    const observer = new ResizeObserver(settle);
    observer.observe(node);
    node.addEventListener("load", settle, true);
    return () => { observer.disconnect(); node.removeEventListener("load", settle, true); };
  }, [compact, !!last, tab, visible]);

  async function act(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); await refresh(); }
    catch (e) {
      if (e instanceof BotRequestError && e.status === 409) await refresh();
      setError((e as Error).message);
    }
    finally { setBusy(false); }
  }
  function prepare(text: string) {
    setDraft(draft.trim() ? draft.trimEnd() + "\n" + text : text);
    if (tab !== "chat") select("chat");
    else input.current?.focus();
  }
  function send() {
    const body = draft.trim();
    if (unavailable || attachments.uploading || (!body && !attachments.has) || busy || invalid.length || body.length > 8000) return;
    const signature = JSON.stringify([body, attachments.media, target]);
    if (attempt.current.body !== signature) attempt.current = { body: signature, key: botClientId() };
    void act(async () => {
      await bots.send(id, attempt.current.key, body, room.revision, group ? recipients.map(m => m.id) : undefined, attachments.media, selected || undefined);
      attachments.clear();
      attempt.current = { body: "", key: "" };
      follow.current = true;
      setDraft(""); if (!group) botRefresh(); input.current?.focus();
    });
  }
  const back = <button aria-label="返回会话列表" className="p-1 md:hidden" onClick={onBack}><ArrowLeft size={19}/></button>;
  if (!data) return <div className="flex items-center gap-3 p-5 text-sm text-slate-600">{compact ? back : menu}{error || "正在打开房间…"}{error && <button className="text-blue-700" onClick={refresh}>重试</button>}</div>;
  const { room, members, suggestion, files } = data;
  const addresses = draft.replace(/^\s*>[^\n]*|~~~.*?(?:~~~|(?![\s\S]))|\x60{3}.*?(?:\x60{3}|(?![\s\S]))|\x60[^\n\x60]*\x60|“[^”]*”|"[^"]*"/gms, " ");
  const mentions = new Set(Array.from(addresses.matchAll(/(?<![\p{L}\p{N}_@.-])@([\p{L}\p{N}_-]+)/gu), match => match[1]));
  const selected = target === "none" || target === "all" || members.some(m => m.id === target) ? target : "";
  const replyTo = selected || room.replyTo;
  const invalid = group && !room.direct ? [...mentions].filter(name => name !== "everyone" && !members.some(m => m.name === name)) : [];
  const available = (bot: typeof room) => bot.enabled && (!bot.computer || bot.computer === data.host.id);
  const unavailable = !group && !available(room);
  const recipients = members.filter(available).filter(m => mentions.size ? mentions.has("everyone") || mentions.has(m.name)
    : replyTo === "all" || replyTo === m.id);
  const role = files.find(f => f.fileName === "SOUL.md")?.body;
  const avatar = room.direct ? <span className="grid size-9 place-items-center rounded-full bg-blue-100 text-sm font-semibold text-blue-700">{room.name.slice(0,1)}</span> : <BotAvatar template={room.template} members={members.map(m => m.template)}/>;
  const setModel = (value: Parameters<typeof bots.setModel>[1]) => void act(() => bots.setModel(id, value));
  const Container = compact ? "section" : "main";
  return <div className="relative flex h-full min-h-0 min-w-0 overflow-hidden">
    <Container className={chatSurface.main + " isolate min-w-0 flex-1 text-slate-800" + (settings ? " max-[1199px]:invisible" : "")}>
    <header className={chatSurface.header + " gap-2 max-sm:h-auto max-sm:flex-wrap max-sm:py-2"}>
      {compact ? back : menu}{avatar}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-sm font-semibold">{room.name}</h1>
        <p className="truncate text-xs text-slate-500">{data.project} · {room.direct ? presence ?? "联系人" : group ? data.people.length + " 人 · " + members.length + " 位 Bot" : !room.enabled ? "已暂停" : unavailable ? "电脑离线" : "只读"}</p>
      </div>
      {group && !room.direct && <button aria-expanded={roster} onClick={() => setRoster(!roster)} className="flex items-center gap-1 rounded-lg p-2 text-xs text-slate-600 hover:bg-slate-50"><Users size={15}/>群成员</button>}
      {group && !room.direct && room.isOwner && <button onClick={() => setEditing(true)} className="rounded-lg border px-3 py-2 text-xs text-slate-600 hover:bg-slate-50">群设置</button>}
      {!group && <button title="Bot 设置" aria-label="Bot 设置" aria-expanded={settings}
        onClick={() => settings ? select(tab) : router.replace("/chat?botRoom=" + id + "&settings=1", { scroll: false })}
        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 aria-expanded:bg-blue-50 aria-expanded:text-blue-700 sm:order-last"><Settings2 size={18}/></button>}
      {!group && <nav className="flex w-full gap-1 rounded-xl bg-slate-100 p-1 sm:w-auto">
        {Object.entries({ chat: "主聊天", home: "首页", files: "记忆文件" }).map(([key, label]) =>
          <button key={key} aria-current={tab === key ? "page" : undefined} onClick={() => select(key)}
            className={"flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs " + (tab === key ? "bg-white font-medium text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-900")}>{label}</button>)}
      </nav>}
    </header>
    {roster && <div className="flex max-h-32 shrink-0 flex-wrap gap-2 overflow-auto border-b px-4 py-3 text-xs">
      {data.people.map((p, i) => <span key={p.id} className="rounded-lg bg-slate-100 px-2 py-1">{p.name}{i === 0 && " · 群主"}</span>)}
      {members.map(m => <span key={m.id} className="rounded-lg bg-blue-50 px-2 py-1 text-blue-700">{m.name} · Bot</span>)}
    </div>}
    {attachments.dialogs}
    {editing && <GroupDialog room={room} close={() => { setEditing(false); void refresh(); }}
      saved={() => { setEditing(false); botRefresh(); void refresh(); }}/>}
    {error && <div role="alert" className="bg-red-50 px-5 py-2 text-sm text-red-700">{error}</div>}
    {tab === "home" && <div className="workspace-scroll flex-1 overflow-auto">
      <div className="mx-auto max-w-3xl px-5 py-8 sm:py-14">
        <div className="flex items-center gap-3">{avatar}<h2 className="min-w-0 flex-1 break-all text-xl font-semibold">{room.name}</h2>
          <button className="flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-2 text-sm text-white hover:bg-blue-700" onClick={() => select("chat")}>进入主聊天<ChevronRight size={15}/></button>
        </div>
        <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-7 text-slate-600">{role}</p>
        {!last && <button className="mt-4 flex w-full items-center justify-between rounded-xl border border-slate-200 p-4 text-left text-sm hover:border-blue-300" onClick={() => prepare(room.preview)}>
          <span><span className="mb-1 block text-xs text-slate-500">试试第一句</span>{room.preview}</span><ChevronRight className="shrink-0" size={16}/>
        </button>}
        <section className="mt-10 border-t pt-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold"><Radar size={18} className="text-blue-600"/>巡视建议</h2>
            <button disabled={busy || unavailable} className="rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50" onClick={() => void act(() => bots.patrol(id))}>{busy ? "巡视中…" : "立即巡视"}</button>
          </div>
          <p className="mt-2 text-xs leading-5 text-slate-500">读取你在此项目的未完成任务和近期变更摘要。{data.checkedAt && "上次巡视 " + botTime(data.checkedAt, true)}</p>
          {suggestion ? <article className="mt-5 rounded-2xl border border-blue-100 bg-blue-50/50 p-5">
            <p className="text-xs font-medium text-blue-700">{suggestion.source}</p>
            <h3 className="mt-2 break-words font-semibold">{suggestion.title}</h3>
            <p className="mt-1 text-sm leading-6 text-slate-600">{suggestion.reason}</p>
            <div className="mt-4 flex items-center gap-4 text-sm">
              <button onClick={() => prepare(suggestion.draft)} className="rounded-lg bg-blue-600 px-3 py-2 text-white">开始 · 填入草稿</button>
              <button disabled={busy} onClick={() => void act(() => bots.dismiss(id, suggestion.key))} className="text-slate-500">忽略</button>
            </div>
          </article> : <p className="mt-5 rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500">{data.checkedAt ? "暂无新建议" : "点击「立即巡视」，查找值得跟进的事项。"}</p>}
        </section>
      </div>
    </div>}
    {!group && <div hidden={tab !== "files"} className="workspace-scroll flex-1 overflow-auto">
      <BotFiles selected={selectedFile} id={id} files={files} saved={file => setData(prev => prev && ({ ...prev, files: prev.files.map(f => f.fileName === file.fileName ? file : f) }))}/>
    </div>}
    {tab === "chat" && <section className={(compact ? "flex min-h-0 flex-1 flex-col px-3 py-3 sm:px-5" : chatSurface.panel) + (last ? "" : " workspace-scroll overflow-y-auto")}>
      <div className={chatSurface.column + (last ? "" : " min-h-fit")}>
        {last ? <div className="relative flex min-h-0 flex-1">
          <div ref={history} className={compact ? "workspace-scroll min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto px-1 pb-5 pt-3" : chatSurface.history} onScroll={event => {
            follow.current = nearChatBottom(event.currentTarget);
            setAway(!follow.current);
          }}>
            {(more ?? data.hasOlder) && <button className="mx-auto block text-xs text-slate-500" disabled={busy} onClick={() => void act(async () => {
              const page = await bots.detail(id, messages[0]?.id);
              setOlder(old => [...page.messages, ...old]); setMore(page.hasOlder);
            })}>加载更早消息</button>}
            {messages.map((m, index) => {
              const bot = members.find(b => b.id === m.botId);
              const retry = m.canRetry && bot && available(bot) && !busy && !messages.some(x => x.retryOf === m.id);
              return <div key={m.id} data-chat-question={m.botId ? undefined : m.id}
                className={compact && !m.botId && !m.mine ? "relative pl-11" : undefined}>
                {compact && !m.botId && !m.mine && <span aria-hidden className="absolute left-0 top-1 grid size-9 place-items-center rounded-xl bg-violet-100 text-sm font-semibold text-violet-700">{m.senderName?.slice(0,1)}</span>}
                {group && !m.botId && <div className={"mb-1 text-xs text-slate-500 " + (m.mine ? "text-right" : "")}>{m.mine ? "我" : m.senderName} · {botTime(m.createdAt)}</div>}
                <MessageBubble team={compact} incoming={!m.mine && !m.botId} onPreviewImage={attachments.show} message={rows[index]} projectId={null} emptyReply={status[m.state] || "暂无回复"}
                  onRetry={retry ? () => void act(() => bots.control(id, m.id, "retry")) : undefined}
                  replyHeader={m.botId && <>
                    <BotAvatar template={bot?.template ?? m.botTemplate ?? "blank-v1"}/>
                    <strong className="break-all text-slate-800">{bot?.name ?? m.botName ?? "Bot"}{!bot && " · 已离群"}</strong>
                    {m.retryOf > 0 && "重试"}
                    {pending(m) && <LoaderCircle size={13} className="animate-spin"/>}
                    {m.state === "queued" && bot && !available(bot) ? "等待恢复" : m.body && status[m.state]}
                    {pending(m) && (room.isOwner || messages.some(x => x.id === m.parentId && x.mine)) && m.state !== "stopping" &&
                      <button disabled={busy} onClick={() => void act(() => bots.control(id, m.id, "stop"))} className="flex items-center gap-1 rounded-lg bg-rose-50 px-2 py-1 text-rose-700"><Square size={11}/>停止</button>}
                  </>}/>
              </div>;
            })}
          </div>
          {!compact && <ChatMessageNavigation messages={rows} scrollRef={history}/>}
          {away && <button aria-label="回到最新消息" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-slate-200 bg-white p-2 shadow-md hover:text-blue-600"
            onClick={() => history.current?.scrollTo({ top: history.current.scrollHeight, behavior: "smooth" })}><ArrowDown size={16}/></button>}
        </div> : <div className={"mt-auto flex shrink-0 flex-col items-center gap-4 pb-6 pt-4 text-center" + (compact ? " mb-auto" : "")}>
          <div className="scale-125">{avatar}</div>
          <h2 className="max-w-full break-words text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{room.name}</h2>
          {group && !room.direct && <p className="text-sm text-slate-500">在下方选择回复 Bot，也可以直接 @ 点名。</p>}
        </div>}
        <div className={last || compact ? "shrink-0 max-sm:pb-7" : "mb-auto shrink-0 pb-8"}>
          {group && !room.direct && <div className="mb-2 flex max-h-24 flex-wrap items-center gap-1.5 overflow-auto text-xs">
            {["everyone", ...members.map(m => m.name)].map(name => <button key={name} onClick={() => {
              setDraft("@" + name + " " + draft); input.current?.focus();
            }} className={"max-w-full truncate rounded-full border px-2 py-1 " + (mentions.has(name) ? "border-blue-300 bg-blue-50 text-blue-700" : "text-slate-600")}>@{name === "everyone" ? "全员" : name}</button>)}
            <span aria-live="polite" className={"break-all " + (invalid.length ? "text-red-600" : "text-slate-500")}>{invalid.length ? "群内没有 @" + invalid.join("、@") :
              recipients.length ? "将回复 · " + recipients.map(m => m.name).join("、") : "仅发到群里"}</span>
          </div>}
          {unavailable && <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {room.enabled ? "固定的执行电脑离线" : "Bot 已暂停，已开始的回复仍会继续"}
            <button className="shrink-0 font-medium underline" disabled={busy} onClick={() => void act(() => bots.configure(id, room.enabled ? { computer: "" } : { enabled: true }))}>{room.enabled ? "跟随后端" : "恢复 Bot"}</button>
          </div>}
          {group && members.some(m => !available(m)) && <p className="mb-2 text-xs text-amber-700">暂停或离线的成员不会回复 · {members.filter(m => !available(m)).map(m => m.name).join("、")}</p>}
          <form {...attachments.events} className={compact ? "relative shrink-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm focus-within:border-blue-300" : chatSurface.composer} onSubmit={event => { event.preventDefault(); send(); }}>
            {attachments.tray}
            <textarea id={compact ? "team-chat-draft" : "bot-chat-draft"} ref={input} aria-label="聊天草稿" rows={1} autoFocus readOnly={busy} maxLength={8000}
              className="workspace-scroll block max-h-[min(25dvh,180px)] min-h-[56px] w-full resize-none bg-transparent px-1 pt-1 text-[14px] leading-6 outline-none placeholder:text-slate-400"
              placeholder={group && !room.direct ? "@成员 或 @everyone，输入消息…" : "给 " + room.name + " 发消息…"}
              value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={submitChatOnEnter}/>
            <div className={"mt-2 flex items-center gap-1 sm:gap-2" + (compact && process.env.NODE_ENV === "development" ? " sm:pr-10" : "")}>
              {attachments.button}
              <span className="mr-auto flex min-w-0 items-center gap-1.5 px-1 text-xs text-slate-500"><Folder size={15} className="shrink-0"/><span className="truncate">{data.project}</span></span>
              {group && !room.direct && <select aria-label="选择回复 Bot" value={selected} onChange={e => setTarget(e.target.value)}
                className="h-9 max-w-[45%] truncate rounded-lg border-0 bg-slate-50 px-2 text-xs text-slate-700">
                <option value="">跟随群设置</option><option value="none">仅发消息</option>
                {members.map(bot => <option key={bot.id} disabled={!available(bot)} value={bot.id}>{bot.name}</option>)}
                <option value="all">全员回复</option>
              </select>}
              {!group && <BotChatModel room={room} source={source} disabled={busy} save={setModel}/>}
              <button type="submit" aria-label="发送" disabled={busy || attachments.uploading || unavailable || (!draft.trim() && !attachments.has) || draft.length > 8000 || !!invalid.length} className={chatSurface.send + " shrink-0"}><ArrowUp size={17}/></button>
            </div>
          </form>
          {!last && !group && room.preview && <button onClick={() => prepare(room.preview)}
            className="mx-auto mt-3 flex max-w-full items-center gap-2 rounded-xl border border-slate-200 bg-white/80 px-4 py-2.5 text-left text-[13px] leading-5 text-slate-600 transition hover:border-blue-300 hover:text-blue-700">
            <CornerDownLeft size={14} className="shrink-0 text-blue-500"/><span className="break-words">{room.preview}</span>
          </button>}
        </div>
      </div>
    </section>}
    </Container>
    {settings && <BotSettingsPanel data={data} source={source} busy={busy} setModel={setModel}
      close={() => select("chat")} save={value => void act(() => bots.configure(id, value))}
      files={name => { setSelectedFile(name); select("files"); }}/>}
  </div>;
}
