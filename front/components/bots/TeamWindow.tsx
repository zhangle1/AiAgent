"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { MessagesSquare, X } from "lucide-react";
import { useTeam } from "./TeamProvider";

const TeamChat = dynamic(() => import("./TeamChat").then(m => m.TeamChat), {
  ssr: false,
  loading: () => <p className="p-5 text-sm text-slate-500">正在打开团队聊天…</p>,
});

export function TeamWindow() {
  const { open, setOpen, directory } = useTeam();
  const [mounted, setMounted] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const unread = directory.rooms.some(r => r.unread);
  useEffect(() => {
    if (!mounted) return;
    if (!open) {
      launcher.current?.focus({ preventScroll: true });
      return;
    }
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (panel.current?.contains(document.activeElement) && !panel.current.querySelector('[role="menu"]')) setOpen(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open, mounted, setOpen]);

  return <>
    {!open && <button type="button" ref={launcher} aria-label="打开团队聊天" title="团队聊天"
      aria-haspopup="dialog" aria-expanded={false} onClick={() => { setMounted(true); setOpen(true); }}
      className="fixed bottom-16 right-4 z-30 grid size-12 place-items-center rounded-full bg-blue-600 text-white shadow-[0_6px_22px_#1d4ed842] ring-4 ring-white/90 transition hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600 max-md:bottom-36">
      <MessagesSquare size={23}/>
      {unread && <span role="status" aria-label="团队聊天有未读消息" className="absolute right-0 top-0 size-3 rounded-full bg-red-500 ring-2 ring-white"/>}
    </button>}
    {mounted && <section ref={panel} role="dialog" aria-modal="false" aria-label="团队聊天" tabIndex={-1} hidden={!open}
      className={(open ? "flex " : "hidden ") + "fixed bottom-4 right-4 z-[95] h-[min(740px,calc(100dvh-2rem))] w-[min(980px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-800 shadow-[0_20px_80px_#0f172a33,0_2px_12px_#0f172a0f] outline-none max-md:bottom-2 max-md:right-2 max-md:h-[min(88dvh,740px)] max-md:w-[calc(100vw-1rem)]"}>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4">
        <MessagesSquare className="text-blue-600" size={17}/>
        <h2 className="mr-auto text-sm font-semibold">团队聊天</h2>
        <button type="button" aria-label="收起团队聊天" title="收起团队聊天 (Esc)" onClick={() => setOpen(false)}
          className="-mr-1.5 grid size-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"><X size={18}/></button>
      </header>
      <TeamChat/>
    </section>}
  </>;
}
