"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { CornerDownLeft, Users } from "lucide-react";
import type { BotRoom } from "@/lib/bot-types";
import { submitChatOnEnter } from "@/components/chat/ChatSurface";
import { BotAvatar } from "./BotAvatar";

type Props = {
  input: RefObject<HTMLTextAreaElement | null>; compact: boolean; busy: boolean;
  room: BotRoom; members: BotRoom[]; available: (bot: BotRoom) => boolean;
  draft: string; setDraft: (text: string) => void;
};

export function BotDraft({ input, compact, busy, room, members, available, draft, setDraft }: Props) {
  const group = room.template === "group" && !room.direct;
  const listId = useId();
  const [caret, setCaret] = useState(-1);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const activeOption = useRef<HTMLButtonElement>(null);
  const prefix = draft.slice(0, caret);
  const slash = group && !busy && !dismissed && caret >= 0 &&
    /(?:^|[\s，。！？、：；])\/([\p{L}\p{N}_-]*)$/u.exec(prefix);
  const query = slash ? slash[1].toLowerCase() : "";
  const options = members.filter(available).map(bot => ({ name: bot.name, label: bot.name, template: bot.template }));
  if (options.length > 1) options.push({ name: "everyone", label: "全员", template: "group" });
  const matches = options.filter(bot => (bot.name + " " + bot.label).toLowerCase().includes(query));
  const selected = Math.min(index, matches.length - 1);
  const open = !!slash && !!matches.length;
  useEffect(() => {
    if (open) activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [selected, open, query]);

  function choose(name: string) {
    if (!slash) return;
    const before = prefix.slice(0, prefix.lastIndexOf("/"));
    const after = draft.slice(caret).replace(/^ /, "");
    const inserted = before + "@" + name + " ";
    if (inserted.length + after.length > 8000) return;
    setDraft(inserted + after);
    setDismissed(true);
    input.current?.focus();
    requestAnimationFrame(() => input.current?.setSelectionRange(inserted.length, inserted.length));
  }

  return <>
    {open && <div className="absolute inset-x-0 bottom-full z-40 mb-2 max-w-sm overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lg">
      <div className="flex items-center justify-between px-2 py-1.5 text-xs text-slate-500">
        <span className="font-medium text-slate-700">选择机器人</span>
        <span className="hidden sm:inline">↑ ↓ 切换　Enter 选择　Esc 关闭</span>
      </div>
      <div id={listId} role="listbox" aria-label="群内机器人" className="workspace-scroll max-h-[min(32dvh,240px)] overflow-y-auto overscroll-contain">
        {matches.map((bot, i) => <button key={bot.name} type="button" role="option" tabIndex={-1}
          ref={i === selected ? activeOption : undefined} id={listId + "-" + i} aria-selected={i === selected}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(bot.name)}
          className={"flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-sm " +
            (i === selected ? "bg-blue-50 text-blue-800" : "text-slate-700 hover:bg-slate-50")}>
          {bot.name === "everyone" ? <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-100"><Users size={17}/></span> : <BotAvatar template={bot.template}/>}
          <span className="min-w-0 flex-1 truncate font-medium">{bot.label}</span>
          {i === selected && <CornerDownLeft size={15} className="text-blue-500"/>}
        </button>)}
      </div>
    </div>}
    <textarea id={compact ? "team-chat-draft" : "bot-chat-draft"} ref={input} aria-label="聊天草稿" rows={1} autoFocus readOnly={busy} maxLength={8000}
      aria-autocomplete={group ? "list" : undefined} aria-controls={open ? listId : undefined}
      aria-activedescendant={open ? listId + "-" + selected : undefined}
      className="workspace-scroll block max-h-[min(25dvh,180px)] min-h-[56px] w-full resize-none bg-transparent px-1 pt-1 text-[14px] leading-6 outline-none placeholder:text-slate-400"
      placeholder={group ? "输入 / 选择机器人，或直接 @成员…" : "给 " + room.name + " 发消息…"}
      value={draft} onChange={e => {
        setDraft(e.target.value); setCaret(e.target.selectionStart); setDismissed(false); setIndex(0);
      }} onSelect={e => {
        const field = e.currentTarget;
        setCaret(field.selectionStart === field.selectionEnd ? field.selectionStart : -1);
      }} onBlur={() => setDismissed(true)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (open && !event.shiftKey) {
          if (event.key === "Escape") { event.preventDefault(); setDismissed(true); return; }
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
            return;
          }
          if (event.key === "Tab" || event.key === "Enter") {
            event.preventDefault(); choose(matches[selected].name); return;
          }
        }
        submitChatOnEnter(event);
      }}/>
  </>;
}
