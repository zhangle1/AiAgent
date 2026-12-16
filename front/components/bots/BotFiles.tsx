"use client";

import { useEffect, useState } from "react";
import { ChevronRight, FolderOpen, FileText, History, Save } from "lucide-react";
import { bots, botTime } from "@/lib/bot-api";
import type { BotFile } from "@/lib/bot-types";

export function BotFiles({ id, files, saved, selected }: { id: string; selected?: string; files: BotFile[]; saved: (file: BotFile) => void }) {
  const [expanded, setExpanded] = useState(true);
  const [name, setName] = useState("MEMORY.md");
  const [edits, setEdits] = useState<Record<string, BotFile>>({});
  const [versions, setVersions] = useState<BotFile[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (selected?.startsWith("memory/")) setExpanded(true);
    if (selected) { setName(selected); setVersions([]); setError(""); }
  }, [selected]);
  const current = files.find(f => f.fileName === name) ?? files[0];
  const generated = ["AGENTS.md", "CLAUDE.md", "bot.json"].includes(name);
  const journal = name.startsWith("memory/");
  const file = edits[name] || current;
  const role = name === "SOUL.md";
  const edit = (body: string) => setEdits({ ...edits, [name]: { ...file, body } });
  async function run(history: boolean) {
    setBusy(true); setError("");
    try {
      if (history) setVersions(await bots.history(id, name));
      else {
        const updated = await bots.save(id, file);
        saved(updated);
        setEdits(prev => { const next = { ...prev }; delete next[name]; return next; });
        setVersions([]);
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="mx-auto flex max-w-4xl flex-col gap-5 px-4 py-6 sm:flex-row sm:p-8">
    <aside className="flex flex-wrap content-start gap-1 sm:w-44 sm:shrink-0 sm:flex-col">
      <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="flex items-center gap-1 rounded-lg p-2 text-sm font-medium hover:bg-white">
        <ChevronRight size={13} className={expanded ? "rotate-90" : ""}/><FolderOpen size={16}/>memory
      </button>
      {[...files].filter(f => expanded || !f.fileName.startsWith("memory/"))
        .sort((a,b) => Number(b.fileName.startsWith("memory/")) - Number(a.fileName.startsWith("memory/"))).map(f => <button key={f.fileName} disabled={busy} onClick={() => { setName(f.fileName); setVersions([]); setError(""); }}
        className={"flex items-center gap-2 rounded-lg p-2 text-sm " + (name === f.fileName ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50")}>
        <FileText size={16} className={f.fileName.startsWith("memory/") ? "ml-3" : ""}/>{f.fileName.replace("memory/", "")}{edits[f.fileName] && edits[f.fileName].body !== f.body && " *"}
      </button>)}
    </aside>
    <div className="min-w-0 flex-1 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{generated || journal ? name : role ? "角色职责" : "长期记忆"}</h2>
        {!generated && <button disabled={busy} className="flex items-center gap-1 text-xs text-slate-600" onClick={() => versions.length ? setVersions([]) : void run(true)}><History size={14}/>版本记录</button>}
      </div>
      <p className="text-sm text-slate-500">{generated ? "由 Bot 设置自动生成，只读。" : journal ? "由主聊天自动维护，仅用于这位 Bot 的主聊天。可编辑或清空。" : role ? "定义回答方式和职责范围。" : "主聊天中说「记住」可追加偏好。长期记忆用于主聊天和群组中的新回复。"}</p>
      {versions.length > 0 && <div className="max-h-52 overflow-auto rounded-xl border bg-slate-50 p-2 text-xs">{versions.map(v =>
        <details key={v.version} className="p-2"><summary className="cursor-pointer">{botTime(v.createdAt, true)} · v{v.version}</summary>
          <p className="my-2 whitespace-pre-wrap break-words">{v.body || "空文件"}</p>
          <button className="text-blue-700" onClick={() => edit(v.body)}>载入编辑器</button>
        </details>)}</div>}
      <textarea aria-label={name} readOnly={generated} value={file.body} onChange={e => edit(e.target.value)} disabled={busy} maxLength={role ? 4000 : 8000}
        placeholder="例如：验收时同时核对报工数量和状态。" className="min-h-[38dvh] w-full resize-y rounded-xl border border-slate-200 p-4 font-mono text-sm leading-7 outline-none focus:border-blue-400"/>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{current.version ? "v" + current.version + " · " + botTime(current.createdAt, true) : generated ? "系统文件" : "暂无记录"}</span>
        {!generated && <button className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-40" onClick={() => void run(false)} disabled={busy || current.body === file.body || (role && !file.body.trim())}><Save size={15}/>保存文件</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  </div>;
}
