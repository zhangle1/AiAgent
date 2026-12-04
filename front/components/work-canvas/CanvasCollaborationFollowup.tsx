import { type ReactNode, useEffect, useRef, useState } from "react";
import { getCollaborationFollowupOptions, submitCollaborationFollowup } from "@/lib/work-canvas-api";
import type { CollaborationFollowup, CollaborationFollowupMode, CollaborationRun, CollaborationTask } from "@/lib/work-canvas-types";

export type FollowupTarget = { runId: string; nodeId: string; attempt: number };

export function canFollowup(run: CollaborationRun, task: CollaborationTask) {
  if (task.stop_requested) return false;
  return (run.status === "running" || run.status === "paused") &&
    (task.status === "pending" || task.status === "running" || task.status === "completed");
}

export function CanvasFollowupComposer({ canvasId, visible, runs, target, onTarget, onReceipt, scopeControl }: {
  canvasId: string;
  visible: boolean;
  runs: CollaborationRun[];
  target: FollowupTarget | null;
  onTarget: (target: FollowupTarget | null) => void;
  onReceipt: (run: CollaborationRun) => void;
  scopeControl: ReactNode;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<CollaborationFollowupMode>("queue");
  const [availability, setAvailability] = useState<{ key: string; canSteer: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitted = useRef<{ key: string; id: string } | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const targets = runs.flatMap(run => run.tasks.filter(task => canFollowup(run, task)).map(task => ({
    key: JSON.stringify([run.id, task.node_id, task.attempt]), run, task,
  })));
  const targetKey = target ? JSON.stringify([target.runId, target.nodeId, target.attempt]) : "";
  const chosen = targets.find(item => item.key === targetKey);
  const native = chosen?.task.agent === "codex" && chosen.task.status === "running";
  const canSteer = native && availability?.key === targetKey && availability.canSteer;
  const runId = chosen?.run.id;
  const nodeId = chosen?.task.node_id;
  const attempt = chosen?.task.attempt;

  useEffect(() => { setMode("queue"); }, [targetKey]);

  useEffect(() => {
    if (!visible || !targetKey) return;
    const frame = window.requestAnimationFrame(() => composer.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [targetKey, visible]);

  useEffect(() => {
    if (!visible || !native || !runId || !nodeId) return;
    const controller = new AbortController();
    let timer: number;
    const probe = async () => {
      try {
        const data = await getCollaborationFollowupOptions(canvasId, runId, nodeId, controller.signal);
        if (!controller.signal.aborted) setAvailability({ key: targetKey, canSteer: data.attempt === attempt && data.can_steer });
      } catch {
        if (!controller.signal.aborted) setAvailability({ key: targetKey, canSteer: false });
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(probe, 2000);
      }
    };
    void probe();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt, canvasId, native, nodeId, runId, targetKey, visible]);

  function choose(key: string) {
    const item = targets.find(value => value.key === key);
    onTarget(item ? { runId: item.run.id, nodeId: item.task.node_id, attempt: item.task.attempt } : null);
    setMode("queue");
    setError("");
  }

  const maySend = !!chosen && !!text.trim() && (mode === "queue" || canSteer) && !busy;
  async function submit() {
    if (!chosen || !maySend || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const body = text.trim();
    const key = JSON.stringify([targetKey, mode, body]);
    if (submitted.current?.key !== key)
      submitted.current = { key, id: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("") };
    try {
      const updated = await submitCollaborationFollowup(canvasId, chosen.run.id, chosen.task.node_id, {
        command_id: submitted.current.id, attempt: chosen.task.attempt, mode, text: body,
      });
      submitted.current = null;
      setText("");
      setMode("queue");
      onReceipt(updated);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "提交补充指令失败。");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <form hidden={!visible} onSubmit={event => { event.preventDefault(); void submit(); }}>
    <textarea ref={composer} id="canvas-followup-text" rows={2} maxLength={4000} value={text} disabled={busy}
      onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
          event.preventDefault();
          void submit();
        }
      }}
      placeholder="输入针对这个 Agent 的任务说明"
      className="mt-1 block min-h-10 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100" />
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap gap-2">
        {scopeControl}
        <select aria-label="补充指令目标" value={chosen?.key ?? ""} onChange={event => choose(event.target.value)} disabled={busy}
          className="max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 sm:max-w-xs">
          <option value="">选择运行和任务</option>
          {targets.map(({ key, run, task }) => <option key={key} value={key}>{run.goal.slice(0, 32)} · {task.title} · 第 {task.attempt} 次</option>)}
        </select>
        <select aria-label="补充指令投递方式" value={mode} disabled={!chosen || busy}
          onChange={event => setMode(event.target.value as CollaborationFollowupMode)}
          className="max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700">
          <option value="queue">排到下一轮（只读）</option>
          <option value="steer" disabled={!canSteer}>追加到当前轮</option>
        </select>
      </div>
      <button type="submit" className="primary-button !px-3 !py-1.5 text-xs" disabled={!maySend}>
        {busy ? "正在提交…" : mode === "steer" ? "追加到当前轮" : "排到下一轮"}
      </button>
    </div>
    {chosen && mode === "steer" && !canSteer && <p role="status" className="mt-1 text-xs text-amber-800">目标轮次暂不可追加，可手动选择下一轮。</p>}
    {error && <p role="alert" className="mt-1 text-xs text-rose-700">{error}</p>}
  </form>;
}

export function CanvasFollowupList({ followups }: { followups: CollaborationFollowup[] }) {
  if (!followups.length) return null;
  return <ul aria-label="补充指令" className="mt-2 space-y-2 border-t border-slate-100 pt-2">
    {followups.map(item => <li key={item.id} className="rounded-md bg-slate-50 p-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="font-medium text-slate-800">{item.mode === "steer" ? "追加到当前轮" : "下一轮（只读）"} · 第 {item.attempt} 次任务</span>
        <span className="text-slate-600">{followupStatus(item)}{item.queue_position && ` · 会话队列序号 ${item.queue_position}`}</span>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.text}</p>
      {item.error && <p className="mt-1 text-rose-700">{item.error}</p>}
    </li>)}
  </ul>;
}

function followupStatus(item: CollaborationFollowup) {
  if (item.status === "pending") return item.mode === "steer" ? "已接收，等待轮次确认" : "已接收，等待目标任务完成或继续派单";
  if (item.status === "running") {
    if (item.delivery_stage === "started") return "Agent 已开始";
    if (item.delivery_stage === "waiting_provider") return "等待 Agent 执行名额";
    if (item.delivery_stage === "preparing") return "会话正在准备";
    return item.delivery_stage === "accepted" ? "会话已接收" : "正在投递";
  }
  return { completed: "已完成", steered: "当前轮已确认接收", held: "等待恢复", stopped: "已停止", failed: "失败", uncertain: "待核对" }[item.status];
}
