import { useEffect, useState } from "react";
import { CanvasDeliverableList } from "@/components/work-canvas/CanvasTaskDeliverables";
import { getCanvasHandoffReply } from "@/lib/work-canvas-api";
import type { CanvasTaskHandoff, CollaborationTask } from "@/lib/work-canvas-types";

type Target = { canvasId: string; runId: string; nodeId: string; attempt: number };
type OpenSession = (nodeId: string, sessionId: string) => void;

export function CanvasTaskHandoffs({ canvasId, runId, task, onOpenSession }: {
  canvasId: string; runId: string; task: CollaborationTask; onOpenSession: OpenSession;
}) {
  const target = { canvasId, runId, nodeId: task.node_id, attempt: task.attempt };
  const historical = task.previous_attempts?.filter(attempt => attempt.handoffs?.length) ?? [];
  if (!task.handoffs?.length && !historical.length) return null;
  return <section aria-label="上游交接" className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
    <p className="font-medium text-slate-900">上游交接</p>
    {!!task.handoffs?.length && <HandoffList sources={task.handoffs} target={target} onOpenSession={onOpenSession} />}
    {historical.map(attempt => <details key={attempt.attempt} className="border-t border-slate-100 pt-1.5">
      <summary className="cursor-pointer">第 {attempt.attempt} 次尝试的交接</summary>
      <HandoffList sources={attempt.handoffs ?? []} target={{ ...target, attempt: attempt.attempt }} onOpenSession={onOpenSession} />
    </details>)}
  </section>;
}

function HandoffList({ sources, target, onOpenSession }: { sources: CanvasTaskHandoff[]; target: Target; onOpenSession: OpenSession }) {
  return <ul className="divide-y divide-slate-100">
    {sources.map(source => <li key={source.node_id} className="space-y-1 py-1.5">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="break-words font-medium">{source.title}</span>
        <span className="text-slate-600">第 {source.attempt} 次尝试</span>
        {source.shared_area && <span className="text-slate-600">{source.shared_area}区共享</span>}
        <button type="button" onClick={() => onOpenSession(source.node_id, source.session_id)} className="ml-auto text-blue-700 underline">打开原会话</button>
      </div>
      {source.expected_deliverable && <p className="whitespace-pre-wrap break-words text-slate-600">
        <span className="mr-2 font-medium">预期交付</span>{source.expected_deliverable}
      </p>}
      {source.snapshot_sha256 && <p className="text-slate-600">
        隔离快照 <code title={source.snapshot_sha256}>{source.snapshot_sha256.slice(0, 12)}</code>
        {source.includes_diff && " · 附差异摘录"}
      </p>}
      {source.deliverables?.length ? <CanvasDeliverableList deliverables={source.deliverables}
        source={{ ...target, nodeId: source.node_id, attempt: source.attempt }} />
        : source.message_id != null && <HandoffReply target={target} source={source} />}
    </li>)}
  </ul>;
}

function HandoffReply({ target: { canvasId, runId, nodeId, attempt }, source }: { target: Target; source: CanvasTaskHandoff }) {
  const [expanded, setExpanded] = useState(false);
  const [reply, setReply] = useState<{ output: string; truncated: boolean }>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    void getCanvasHandoffReply(canvasId, runId, nodeId, attempt, source.node_id, controller.signal)
      .then(response => { if (!controller.signal.aborted) setReply(response); })
      .catch(value => {
        if (!controller.signal.aborted) setError(value instanceof Error ? value.message : "无法读取上游回复。");
      });
    return () => controller.abort();
  }, [expanded, canvasId, runId, nodeId, attempt, source.node_id]);
  return <details onToggle={event => {
    const open = event.currentTarget.open;
    setExpanded(open);
    if (!open) { setReply(undefined); setError(""); }
  }}>
    <summary className="cursor-pointer text-blue-700">查看上游回复 #{source.message_id}</summary>
    {expanded && (error ? <p role="alert" className="mt-1 text-rose-700">{error}</p>
      : !reply ? <p role="status" className="mt-1">正在读取原回复…</p>
      : <><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2">{reply.output || "回复正文为空。"}</pre>
        {reply.truncated && <p className="mt-1 text-slate-500">此处显示交接时使用的前部摘录。</p>}</>)}
  </details>;
}
