"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, Pause, Pencil, Play, Settings2 } from "lucide-react";
import { bots, botRefresh } from "@/lib/bot-api";
import type { BotRoom } from "@/lib/bot-types";

export type BotMenuTarget = { room: BotRoom; x: number; y: number };

export function BotMenu({ target, close, settings }: {
  target: BotMenuTarget; close: () => void; settings: () => void;
}) {
  const { room, x, y } = target;
  const ref = useRef<HTMLDialogElement>(null);
  const [rename, setRename] = useState(false);
  const [name, setName] = useState(room.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
      botRefresh();
      window.dispatchEvent(new Event("aiagent:bot-configured"));
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const action = "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100 focus-visible:bg-blue-50";
  return <dialog ref={ref} aria-label={rename ? "重命名 Bot" : "Bot 操作"} onCancel={close}
    onClick={event => { if (event.target === ref.current) close(); }}
    style={rename ? undefined : { left: Math.max(6, Math.min(x, innerWidth - 210)), top: Math.max(6, Math.min(y, innerHeight - 224)) }}
    className={"fixed rounded-2xl border border-slate-200 bg-white text-slate-800 shadow-xl " +
      (rename ? "m-auto w-[min(360px,92vw)] backdrop:bg-slate-900/25" : "inset-auto m-0 w-[200px] backdrop:bg-transparent")}>
    {rename ? <form className="space-y-4 p-5" onSubmit={event => {
      event.preventDefault(); void run(() => bots.configure(room.id, { name: name.trim() }));
    }}>
      <h2 className="font-semibold">重命名 Bot</h2>
      <input autoFocus aria-label="新名称" maxLength={32} onFocus={e => e.target.select()} value={name} onChange={e => setName(e.target.value)}
        className="w-full rounded-lg border p-2 text-sm focus:border-blue-500 focus:outline-none"/>
      <div className="flex justify-end gap-2 text-sm"><button type="button" onClick={close} className="px-3">取消</button>
        <button disabled={busy || !name.trim()} className="rounded-lg bg-blue-600 px-4 py-2 text-white disabled:opacity-50">保存名称</button></div>
    </form> : <fieldset disabled={busy} className="p-1.5">
      <button className={action} onClick={() => setRename(true)}><Pencil size={15}/>重命名</button>
      <button className={action} onClick={settings}><Settings2 size={15}/>Bot 设置</button>
      <button className={action} onClick={() => void run(() => bots.configure(room.id, { enabled: !room.enabled }))}>
        {room.enabled ? <Pause size={15}/> : <Play size={15}/>}{room.enabled ? "暂停 Bot" : "恢复 Bot"}</button>
      <hr className="my-1 border-slate-100"/>
      <button className={action} onClick={() => void run(() => navigator.clipboard.writeText(location.origin + "/chat?botRoom=" + room.id))}><Copy size={15}/>复制聊天链接</button>
    </fieldset>}
    {error && <p role="alert" className="px-4 pb-3 text-xs text-red-600">{error}</p>}
  </dialog>;
}
