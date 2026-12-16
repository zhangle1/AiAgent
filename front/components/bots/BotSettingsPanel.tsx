"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, Brain, CalendarClock, ChevronRight, FileText, Folder, Laptop, Power, Radar, ShieldCheck, X } from "lucide-react";
import type { BotDetail, BotSelection, BotSettings } from "@/lib/bot-types";
import { BotAvatar } from "./BotAvatar";
import { BotChatModel, type useBotModels } from "./BotModelPicker";

const row = "flex min-h-11 items-center gap-2.5 border-b border-slate-200/70 px-3 py-2 text-[13px] text-slate-700 last:border-0";
const field = "ml-auto min-w-0 max-w-[62%] truncate rounded-lg bg-transparent p-1 text-right text-xs text-slate-600 hover:bg-white focus:ring-2 focus:ring-blue-200";

function Switch({ label, checked, change }: { label: string; checked: boolean; change: (checked: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => change(!checked)}
    className={"ml-auto flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition " + (checked ? "bg-blue-600" : "bg-slate-300")}>
    <span className={"size-4 rounded-full bg-white shadow transition-transform " + (checked ? "translate-x-4" : "")}/>
  </button>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3 className="mb-2 pl-2 text-xs font-medium text-slate-500">{title}</h3>
    <div className="rounded-xl bg-slate-100/90">{children}</div></section>;
}

export function BotSettingsPanel({ data, source, busy, close, save, setModel, files }: {
  data: BotDetail; source: ReturnType<typeof useBotModels>; busy: boolean;
  close: () => void; save: (settings: BotSettings) => void;
  setModel: (next: BotSelection) => void; files: (name: string) => void;
}) {
  const { room, host } = data;
  const [width, setWidth] = useState(396);
  const [max, setMax] = useState(600);
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ start: number; width: number } | null>(null);
  const offline = room.computer && room.computer !== host.id;
  useEffect(() => {
    const container = ref.current!.parentElement!;
    const observer = new ResizeObserver(() => setMax(Math.max(320, Math.min(720, container.clientWidth - 440))));
    observer.observe(container);
    try { setWidth(Number(localStorage.getItem("bot-settings-width")) || 396); } catch {}
    return () => observer.disconnect();
  }, []);
  const actual = Math.min(max, Math.max(320, width));
  function resize(value: number, persist = false) {
    const next = Math.min(max, Math.max(320, value));
    setWidth(next);
    if (persist) try { localStorage.setItem("bot-settings-width", String(next)); } catch {}
  }
  return <aside ref={ref} aria-label="Bot 设置面板" style={{ width: actual }}
    onKeyDown={e => { if (e.key === "Escape" && !e.defaultPrevented) close(); }}
    className="relative z-20 flex min-h-0 shrink-0 flex-col border-l border-slate-200 bg-white max-[1199px]:absolute max-[1199px]:inset-0 max-[1199px]:!w-full">
    <div role="separator" tabIndex={0} aria-label="调整 Bot 设置宽度" aria-orientation="vertical"
      aria-valuemin={320} aria-valuemax={max} aria-valuenow={actual}
      className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none items-center justify-center hover:bg-blue-200/60 focus-visible:bg-blue-200 min-[1200px]:flex"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: event.clientX, width: actual };
      }}
      onPointerMove={e => { if (drag.current) resize(drag.current.width + drag.current.start - e.clientX); }}
      onPointerUp={e => { if (drag.current) resize(drag.current.width + drag.current.start - e.clientX, true); drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={e => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        resize(e.key === "Home" ? 320 : e.key === "End" ? max : actual + (e.key === "ArrowLeft" ? 16 : -16), true);
      }}>
      <div className="h-10 w-1 rounded-full bg-slate-300"/>
    </div>
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-4 lg:h-16">
      <h2 className="text-sm font-semibold">Bot 设置</h2>
      <button aria-label="关闭 Bot 设置" onClick={close} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={17}/></button>
    </header>
    <fieldset disabled={busy} className="workspace-scroll min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4">
      <div className="flex items-center gap-3 rounded-xl bg-slate-100 p-3">
        <BotAvatar template={room.template}/><strong className="truncate text-sm">{room.name}</strong>
        <span className="ml-auto shrink-0 text-xs text-slate-500">{!room.enabled ? "已暂停" : offline ? "电脑离线" : "已启用"}</span>
      </div>
      <Section title="智能体">
        <div className={row}><Bot size={16}/>智能体<div className="ml-auto flex min-w-0">
          <BotChatModel room={room} source={source} disabled={busy} save={setModel}/></div></div>
        <div className={row}><ShieldCheck size={16}/>权限<span className="ml-auto text-xs text-slate-500">{room.model.startsWith("codex:") ? "项目只读" : "仅聊天上下文"}</span></div>
        <label className={row}><Laptop size={16}/>电脑
          <select aria-label="执行电脑" value={room.computer} className={field} onChange={e => save({ computer: e.target.value })}>
            <option value="">自动 · 跟随后端</option>
            <option value={host.id}>固定 · {host.label} {host.id.slice(0, 5)}</option>
            {offline && <option value={room.computer} disabled>已固定的电脑离线</option>}
          </select></label>
        <div className={row}><Power size={16}/>启用 Bot<Switch label="启用 Bot" checked={room.enabled} change={enabled => save({ enabled })}/></div>
      </Section>
      <p className="-mt-3 px-2 text-xs leading-5 text-slate-500">暂停后暂缓排队任务，已开始的回复继续执行。关闭网页不会中断后台任务。</p>
      <Section title="项目">
        <div className={row}><Folder size={16}/>绑定项目<span className="ml-auto max-w-[60%] truncate text-xs">{data.project}</span></div>
      </Section>
      <Section title="计划">
        <label className={row}><Radar size={16}/>巡视<select aria-label="巡视间隔" className={field} value={room.patrolHours} onChange={e => save({ patrolHours: Number(e.target.value) })}>
          {[0, 1, 4, 12, 24].map(h => <option key={h} value={h}>{h ? "每 " + h + " 小时" : "仅手动"}</option>)}</select></label>
        <label className={row}><CalendarClock size={16}/>长期无活动<select aria-label="长期无活动" className={field} value={room.inactiveDays} onChange={e => save({ inactiveDays: Number(e.target.value) })}>
          {[3, 5, 7, 14, 30].map(d => <option key={d} value={d}>{d} 天</option>)}</select></label>
        <div className={row}><Brain size={16}/>自动记忆<Switch label="自动记忆" checked={room.autoMemory} change={autoMemory => save({ autoMemory })}/></div>
      </Section>
      <p className="-mt-3 px-2 text-xs leading-5 text-slate-500">主聊天自动记录近期问题，每晚整理。用「记住」保存长期偏好。关闭后停止自动记录和近期回忆，已有长期记忆仍生效。</p>
      <Section title="职责与记忆">
        {["SOUL.md", "MEMORY.md", "memory/工作日志.md", "bot.json"].map(name =>
          <button key={name} className={row + " w-full hover:text-blue-600"} onClick={() => files(name)}>
            <FileText size={15}/>{name}<ChevronRight className="ml-auto" size={14}/></button>)}
      </Section>
    </fieldset>
  </aside>;
}
