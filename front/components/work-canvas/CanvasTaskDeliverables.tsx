import { useEffect, useState } from "react";
import { ClipboardCheck, FileText } from "lucide-react";
import { MarkdownDocumentPreview } from "@/components/MarkdownDocumentPreview";
import { CanvasCollaborationWriteArtifact } from "@/components/work-canvas/CanvasCollaborationWriteArtifact";
import { getCanvasTaskDeliverable } from "@/lib/work-canvas-api";
import type { CanvasTaskDeliverable, CollaborationRun, CollaborationTask } from "@/lib/work-canvas-types";

type DeliverySource = { canvasId: string; runId: string; nodeId: string; attempt: number };

export function CanvasExpectedDeliverableField({ taskTitle, value, disabled, onChange }: {
  taskTitle: string; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  return <label className="mt-2 block text-xs font-medium text-slate-700">预期交付（选填）
    <textarea aria-label={`${taskTitle}的预期交付`} rows={2} maxLength={1000} value={value} disabled={disabled}
      placeholder="如 Markdown 报告、代码差异或测试记录"
      onChange={event => onChange(event.target.value)} className="mt-1 block w-full resize-y rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm font-normal" />
  </label>;
}

export function CanvasTaskDeliverables({ canvasId, run, task }: { canvasId: string; run: CollaborationRun; task: CollaborationTask }) {
  const historical = task.previous_attempts?.filter(attempt => attempt.deliverables?.length) ?? [];
  if (!task.expected_deliverable && !task.deliverables?.length && !task.write_artifact && !historical.length) return null;
  const source = { canvasId, runId: run.id, nodeId: task.node_id, attempt: task.attempt };
  const recipients = run.tasks.filter(item => item.depends_on.includes(task.node_id));
  const received = recipients.filter(item => item.handoffs?.some(handoff => handoff.node_id === task.node_id && handoff.attempt === task.attempt));
  const awaiting = recipients.filter(item => item.status === "pending" && !received.includes(item));
  return <section aria-label="任务交付物" className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
    <p className="font-medium text-slate-900">任务交付物</p>
    {task.expected_deliverable && <div className="rounded-md bg-slate-50 px-2 py-1.5">
      <p className="font-medium text-slate-700">已批准的预期交付</p>
      <p className="mt-1 whitespace-pre-wrap break-words">{task.expected_deliverable}</p>
    </div>}
    {!!received.length && <p className="break-words">已交接给 {received.map(item => item.title).join("、")}</p>}
    {!!awaiting.length && <p className="break-words">待交接给 {awaiting.map(item => item.title).join("、")}</p>}
    <CanvasDeliverableList source={source} deliverables={task.deliverables} />
    {task.write_artifact && <CanvasCollaborationWriteArtifact key={task.write_artifact.snapshot_sha256} canvasId={canvasId}
      runId={run.id} nodeId={task.node_id} artifact={task.write_artifact} accepted={run.status === "accepted"} />}
    {historical.map(attempt => <details key={attempt.attempt}>
      <summary className="cursor-pointer">第 {attempt.attempt} 次尝试的交付物</summary>
      <CanvasDeliverableList source={{ ...source, attempt: attempt.attempt }} deliverables={attempt.deliverables} />
    </details>)}
  </section>;
}

export function CanvasDeliverableList({ source, deliverables }: { source: DeliverySource; deliverables?: CanvasTaskDeliverable[] | null }) {
  if (!deliverables?.length) return null;
  return <ul className="divide-y divide-slate-100">
    {deliverables.map(item => <li key={`${source.attempt}:${item.id}:${item.content_sha256}`} className="py-1.5">
      <DeliverablePreview source={source} item={item} />
    </li>)}
  </ul>;
}

function DeliverablePreview({ source: { canvasId, runId, nodeId, attempt }, item }: { source: DeliverySource; item: CanvasTaskDeliverable }) {
  const [open, setOpen] = useState(false);
  const [markdown, setMarkdown] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void getCanvasTaskDeliverable(canvasId, runId, nodeId, attempt, item.id, controller.signal)
      .then(result => { if (!controller.signal.aborted) setMarkdown(result.markdown); })
      .catch(value => { if (!controller.signal.aborted) setError(value instanceof Error ? value.message : "无法读取交付物。"); });
    return () => controller.abort();
  }, [canvasId, runId, nodeId, attempt, item.id, open]);
  const Icon = item.kind === "test_evidence" ? ClipboardCheck : FileText;
  return <details onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) { setMarkdown(undefined); setError(""); }
  }}>
    <summary className="cursor-pointer text-blue-700">
      <Icon size={13} className="mx-1 inline-block align-text-bottom" aria-hidden />
      <span className="break-words font-medium">{item.title}</span>
      <span className="ml-2 text-slate-500">第 {attempt} 次 · <code title={item.content_sha256}>{item.content_sha256.slice(0, 8)}</code></span>
    </summary>
    {open && (error ? <p role="alert" className="mt-1 text-rose-700">{error}</p>
      : markdown === undefined ? <p className="mt-1" role="status">正在读取交付物…</p>
      : <div className="mt-1 max-h-72 overflow-auto rounded bg-slate-50 px-2 py-1.5">
        <MarkdownDocumentPreview content={markdown} staticPreview />
        {item.truncated && <p className="mt-1 text-slate-500">当前版本保存了前部摘录，完整回复可在原会话核对。</p>}
      </div>)}
  </details>;
}
