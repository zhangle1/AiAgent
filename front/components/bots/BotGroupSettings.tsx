"use client";

import { useEffect, useRef, useState } from "react";
import { Users, X } from "lucide-react";
import { bots } from "@/lib/bot-api";
import type { BotContact, BotGroupSettings, BotRoom } from "@/lib/bot-types";
import { BotAvatar } from "./BotAvatar";
import { contactPresence } from "./contactPresence";
import { useTeam } from "./TeamProvider";

export function GroupFields({ project, choices, value, change }: {
  project: number;
  choices: BotRoom[]; value: BotGroupSettings; change: (settings: BotGroupSettings) => void;
}) {
  const { members, replyTo, people = [] } = value;
  const { open, loaded, directory } = useTeam();
  const [snapshot, setSnapshot] = useState<BotContact[]>([]);
  const live = open && loaded;
  const contacts = (live ? directory.contacts : snapshot).filter(c => c.projects.includes(project));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setSnapshot([]);
    setFailed(false);
    if (live) return;
    bots.contacts().then(contacts => {
      if (current) setSnapshot(contacts);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [live, project]);
  function toggle(id: string, checked: boolean) {
    const next = checked ? [...members, id] : members.filter(m => m !== id);
    change({ ...value, members: next, replyTo: !checked && replyTo === id ? "none" : replyTo });
  }
  return <>
    <fieldset>
      <legend className="mb-2">选择同项目的 1–8 个 Bot，已选 {members.length} 个</legend>
      {choices.length < 1 && <p className="mb-2 text-amber-700">请先在此项目创建至少一个 Bot。</p>}
      <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">{choices.map(bot =>
        <label key={bot.id} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-xl border p-2 has-[:checked]:border-blue-400 has-[:checked]:bg-blue-50 has-[:disabled]:opacity-50">
          <input type="checkbox" checked={members.includes(bot.id)} disabled={members.length >= 8 && !members.includes(bot.id)}
            onChange={e => toggle(bot.id, e.target.checked)}/>
          <BotAvatar template={bot.template}/>
          <span title={bot.name} className="min-w-0 truncate">{bot.name}<span className="block text-[11px] text-slate-500">{bot.model.startsWith("codex:") ? "Codex" : "普通模型"}</span></span>
        </label>)}</div>
    </fieldset>
    <fieldset>
      <legend className="mb-1.5 font-medium text-slate-800">邀请项目成员或客户 · 已选 {people.length} 人</legend>
      <p className="mb-2 leading-5 text-slate-500">客户可查看入群后的消息和附件，也可 @ Bot。邀请客户不会授予项目权限。</p>
      <div className="max-h-44 space-y-1 overflow-auto">
        {[...contacts, ...people.filter(id => !contacts.some(c => c.id === id)).map(id => ({ id, name: "原成员（不可用）", online: false, customer: false }))].map(c =>
          <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-lg border p-2 has-[:checked]:border-blue-300 has-[:checked]:bg-blue-50">
            <input type="checkbox" aria-label={"邀请 " + c.name} checked={people.includes(c.id)}
              disabled={people.length >= 32 && !people.includes(c.id)}
              onChange={e => change({ ...value, people: e.target.checked ? [...people, c.id] : people.filter(i => i !== c.id) })}/>
            <span className="truncate">{c.name}</span>{c.customer && <span className="rounded bg-amber-50 px-1.5 text-xs text-amber-800">客户</span>}<span className={"ml-auto " + contactPresence(c).text}>{contactPresence(c).label}</span>
          </label>)}
        {!contacts.length && <p className="text-slate-500">{failed ? "联系人暂时不可用" : "暂无其他同项目用户"}</p>}
      </div>
    </fieldset>
    <label className="block">未 @ 成员时
      <select className="mt-1.5 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-400"
        value={replyTo} onChange={e => change({ ...value, replyTo: e.target.value })}>
        <option value="none">仅保存消息</option>
        {choices.filter(c => members.includes(c.id)).map(c => <option key={c.id} value={c.id}>由 {c.name} 回复</option>)}
        <option value="all">全员回复</option>
      </select>
    </label>
    <p className="leading-5 text-slate-500">明确 @ 成员时，只有被点名的 Bot 回复。全员回复会分别调用每位成员的模型。</p>
  </>;
}

export function GroupDialog({ room, close, saved }: { room: BotRoom; close: () => void; saved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [initial] = useState(room);
  const [value, change] = useState<BotGroupSettings>({ members: room.members, people: room.people, replyTo: room.replyTo });
  const [choices, setChoices] = useState<BotRoom[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const stale = initial.revision !== room.revision;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let live = true;
    bots.library().then(library => {
      if (live) setChoices(library.rooms.filter(r => r.template !== "group" && r.projectId === initial.projectId));
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; el.close(); };
  }, [initial]);
  async function save() {
    setBusy(true);
    try { await bots.updateGroup(initial.id, initial.revision, value); saved(); }
    catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  }
  return <dialog ref={dialog} aria-label="群设置" onCancel={close} className="m-auto w-[520px] max-w-[94vw] overflow-hidden rounded-2xl bg-white p-0 text-slate-800 shadow-xl backdrop:bg-slate-950/35">
    <div className="flex max-h-[88dvh] flex-col">
      <header className="flex items-center gap-2 border-b px-5 py-4"><Users size={17}/><h2 className="mr-auto truncate text-sm font-semibold">{room.name} · 群设置</h2>
        <button aria-label="关闭" onClick={close}><X size={17}/></button></header>
      <div className="workspace-scroll space-y-4 overflow-y-auto p-5 text-xs text-slate-600">
        {choices ? <GroupFields project={room.projectId} choices={choices} value={value} change={change}/> : !error && "正在加载成员…"}
        {(initial.members.some(id => !value.members.includes(id)) || initial.people.some(id => !value.people?.includes(id))) &&
          <p className="rounded-lg bg-amber-50 p-3 leading-5 text-amber-800">移出成员将停止相关的待处理回复。已有消息会保留，重新加入后从新消息开始。</p>}
        {(stale || error) && <p role="alert" className="text-red-600">{stale ? "群设置已更新，请关闭后重新打开。" : error}</p>}
      </div>
      <footer className="flex items-center justify-end gap-4 border-t px-5 py-3 text-sm">
        <button onClick={close}>取消</button>
        <button disabled={!choices || busy || stale || value.members.length < 1} onClick={save} className="rounded-lg bg-blue-600 px-4 py-2 text-white disabled:opacity-40">保存群设置</button>
      </footer>
    </div>
  </dialog>;
}
