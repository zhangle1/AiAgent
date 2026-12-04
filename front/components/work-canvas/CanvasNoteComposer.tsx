import { useRef, useState } from "react";
import { publishCanvasNote } from "@/lib/work-canvas-api";
import type { CanvasNoteKind, CollaborationRun } from "@/lib/work-canvas-types";

export const canvasNoteKinds: Record<CanvasNoteKind, string> = { progress: "进展", question: "提问", handoff: "交接" };

export function CanvasNoteComposer({ canvasId, run, initialNodeId, onPublished }: {
  canvasId: string; run: CollaborationRun; initialNodeId?: string; onPublished: () => void;
}) {
  const initialTask = run.tasks.find(task => task.node_id === initialNodeId);
  const [target, setTarget] = useState(initialTask ? { id: initialTask.node_id, attempt: initialTask.attempt } : undefined);
  const [kind, setKind] = useState<CanvasNoteKind>("progress");
  const [text, setText] = useState("");
  const [fromReply, setFromReply] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const attempted = useRef<{ payload: string; commandId: string } | null>(null);
  const task = run.tasks.find(item => item.node_id === target?.id);
  const attemptChanged = task && task.attempt !== target?.attempt;
  const canQuote = task?.status === "completed";

  async function submit() {
    if (!target || !task || attemptChanged || sending.current || (fromReply ? !canQuote : !text.trim())) return;
    const input = { attempt: target.attempt, kind, text: fromReply ? undefined : text.trim(), from_reply: fromReply };
    const payload = JSON.stringify([target.id, input]);
    if (attempted.current?.payload !== payload) {
      const commandId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
      attempted.current = { payload, commandId };
    }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await publishCanvasNote(canvasId, run.id, target.id, { ...input, command_id: attempted.current.commandId });
      setText("");
      setFromReply(false);
      attempted.current = null;
      onPublished();
    } catch (value) {
      setError(value instanceof Error ? value.message : "保存协作记录失败。");
    } finally { sending.current = false; setBusy(false); }
  }

  return <form aria-label="添加协作记录" onSubmit={event => { event.preventDefault(); void submit(); }} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
    <div className="flex flex-wrap gap-2">
      <select aria-label="记录关联任务" value={target?.id ?? ""} disabled={busy} onChange={event => {
        const next = run.tasks.find(item => item.node_id === event.target.value);
        setTarget(next ? { id: next.node_id, attempt: next.attempt } : undefined);
        setFromReply(false);
      }} className="min-w-36 max-w-full flex-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm">
        <option value="">选择任务</option>
        {run.tasks.map(item => <option key={item.node_id} value={item.node_id}>{item.title} · 第 {item.attempt} 次</option>)}
      </select>
      <select aria-label="记录类型" value={kind} disabled={busy} onChange={event => setKind(event.target.value as CanvasNoteKind)}
        className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm">
        {Object.entries(canvasNoteKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </div>
    {canQuote && <label className="flex items-center gap-2 text-xs text-slate-700">
      <input type="checkbox" checked={fromReply} disabled={busy} onChange={event => setFromReply(event.target.checked)} />引用本次 Agent 的已保存回复
    </label>}
    {fromReply ? <p className="text-xs text-slate-600">保存回复的前 4000 字，并标注来源。</p> :
      <textarea aria-label="协作记录内容" placeholder="写进展、提问或交接摘要" rows={3} maxLength={4000} disabled={busy} value={text}
        onChange={event => setText(event.target.value)} className="w-full resize-y rounded-md border border-slate-200 bg-white p-2 text-sm" />}
    {attemptChanged && <p role="alert" className="text-xs text-amber-800">任务已进入第 {task.attempt} 次尝试。<button type="button" disabled={busy}
      onClick={() => { setTarget({ id: task.node_id, attempt: task.attempt }); setFromReply(false); }} className="ml-1 underline">改为关联当前尝试</button></p>}
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
    <button type="submit" disabled={busy || !target || !!attemptChanged || (fromReply ? !canQuote : !text.trim())} className="primary-button">
      {busy ? "正在记录…" : "保存协作记录"}
    </button>
  </form>;
}
