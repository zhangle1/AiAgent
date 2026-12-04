import { useRef, useState } from "react";
import { CanvasExecutionFields, type CanvasExecutionAssignment } from "@/components/work-canvas/CanvasExecutionFields";
import { CanvasExpectedDeliverableField } from "@/components/work-canvas/CanvasTaskDeliverables";
import { canvasProviderIssue, useCanvasProviderStatus } from "@/components/work-canvas/CanvasProviderStatus";
import { decideCanvasSubtask } from "@/lib/work-canvas-api";
import type { CodeProject } from "@/lib/code-repository-types";
import type { CanvasSubtaskDecision, CanvasSubtaskProposal, CollaborationRun } from "@/lib/work-canvas-types";

export function CanvasSubtaskProposals({ canvasId, run, projects, onChanged, onOpenTask }: {
  canvasId: string;
  run: CollaborationRun;
  projects: CodeProject[];
  onChanged: (run: CollaborationRun, approved: boolean) => void;
  onOpenTask: (nodeId: string, sessionId: string) => void;
}) {
  const proposals = run.subtask_proposals ?? [];
  if (!proposals.length) return null;
  const pending = proposals.filter(proposal => proposal.status === "pending");
  return <section aria-label="子任务建议" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
    <h3 className="text-sm font-semibold text-slate-900">子任务建议{pending.length > 0 && <span className="ml-2 text-xs font-normal text-slate-600">{pending.length} 项待审批</span>}</h3>
    {[...pending, ...proposals.filter(proposal => proposal.status !== "pending")].map(proposal =>
      <CanvasSubtaskCard key={proposal.id} canvasId={canvasId} run={run} proposal={proposal}
        project={projects.find(project => project.id === proposal.project_id)} onChanged={onChanged} onOpenTask={onOpenTask} />)}
  </section>;
}

function CanvasSubtaskCard({ canvasId, run, proposal, project, onChanged, onOpenTask }: {
  canvasId: string; run: CollaborationRun; proposal: CanvasSubtaskProposal; project?: CodeProject;
  onChanged: (run: CollaborationRun, approved: boolean) => void;
  onOpenTask: (nodeId: string, sessionId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [title, setTitle] = useState(proposal.title);
  const [instruction, setInstruction] = useState(proposal.instruction);
  const [expectedDeliverable, setExpectedDeliverable] = useState(proposal.expected_deliverable ?? "");
  const [assignment, setAssignment] = useState<CanvasExecutionAssignment>({ agent: "codex" });
  const [dependencies, setDependencies] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const attempted = useRef<{ payload: string; id: string } | null>(null);
  const { checks } = useCanvasProviderStatus();
  const issue = canvasProviderIssue(checks, assignment.agent, Boolean(project));
  const source = run.tasks.find(task => task.node_id === proposal.source_node_id);
  const created = run.tasks.find(task => task.node_id === proposal.approved_node_id);
  const pending = proposal.status === "pending";
  const mayApprove = pending && run.tasks.length < 10 && ["running", "paused", "completed", "failed"].includes(run.status);
  const receivesReviewDiff = !assignment.repositoryId && run.tasks.some(task => task.write_repository_id &&
    (task.node_id === proposal.source_node_id || dependencies.includes(task.node_id)));

  async function decide(action: CanvasSubtaskDecision["action"]) {
    const approval = action === "approve";
    if (sending.current || !pending || (approval && (!mayApprove || issue || !title.trim() || !instruction.trim()))) return;
    const input = approval ? {
      action, title: title.trim(), instruction: instruction.trim(), agent: assignment.agent, depends_on: dependencies, write_repository_id: assignment.repositoryId,
      expected_deliverable: expectedDeliverable.trim(),
    } : { action };
    const payload = JSON.stringify(input);
    if (attempted.current?.payload !== payload) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
      attempted.current = { payload, id };
    }
    setError("");
    setBusy(true);
    sending.current = true;
    try {
      const updated = await decideCanvasSubtask(canvasId, run.id, proposal.id, { ...input, command_id: attempted.current.id });
      setExpanded(false);
      onChanged(updated, approval);
    } catch (value) {
      setError(value instanceof Error ? value.message : "处理子任务建议失败。");
    } finally { sending.current = false; setBusy(false); }
  }

  return <article className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1">
        <h4 className="break-words font-medium text-slate-900">{proposal.title}</h4>
        <p className="mt-0.5 break-words text-xs text-slate-500">{source?.title ?? "来源任务"} · 第 {proposal.source_attempt} 次尝试</p>
      </div>
      {pending ? <button type="button" aria-expanded={expanded} disabled={busy} onClick={() => setExpanded(value => !value)} className="secondary-button">
        {expanded ? "收起" : "核对子任务"}
      </button> : created ? <button type="button" onClick={() => onOpenTask(created.node_id, created.session_id)} className="secondary-button">打开已创建任务</button> :
        <span className="text-xs text-slate-500">{proposal.status === "approved" ? "已批准" : "已忽略"}</span>}
    </div>
    {expanded && pending && <form aria-label="审批子任务" onSubmit={event => { event.preventDefault(); void decide("approve"); }} className="mt-3 space-y-2">
      <label className="block text-xs font-medium">子任务名称
        <input value={title} disabled={busy || !mayApprove} maxLength={160} onChange={event => setTitle(event.target.value)}
          className="mt-1 block w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm font-normal" />
      </label>
      <label className="block text-xs font-medium">子任务说明
        <textarea value={instruction} disabled={busy || !mayApprove} maxLength={4000} rows={3} onChange={event => setInstruction(event.target.value)}
          className="mt-1 block w-full resize-y rounded-md border border-slate-200 px-2 py-1.5 text-sm font-normal" />
      </label>
      <CanvasExpectedDeliverableField taskTitle={proposal.title} disabled={busy || !mayApprove}
        value={expectedDeliverable} onChange={setExpectedDeliverable} />
      <CanvasExecutionFields label="子任务" project={project} assignment={assignment} onChange={setAssignment} disabled={busy || !mayApprove} />
      {receivesReviewDiff && <p className="text-xs text-slate-600">所选 Agent 会收到上游隔离修改的差异节选。</p>}
      <details className="text-xs text-slate-700">
        <summary className="cursor-pointer">执行依赖</summary>
        <p className="mt-1">继承来源任务的结果{source ? ` · ${source.title}` : ""}</p>
        {run.tasks.filter(task => task.node_id !== proposal.source_node_id).map(task => <label key={task.node_id} className="mt-1 flex items-center gap-2">
          <input type="checkbox" checked={dependencies.includes(task.node_id)} disabled={busy || !mayApprove} onChange={event =>
            setDependencies(current => event.target.checked ? [...current, task.node_id] : current.filter(id => id !== task.node_id))} />
          等待 {task.title}
        </label>)}
      </details>
      {!mayApprove && <p className="text-xs text-slate-600">此运行当前无法添加子任务。</p>}
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy} onClick={() => void decide("dismiss")} className="secondary-button">忽略建议</button>
        <button type="submit" disabled={busy || !mayApprove || Boolean(issue) || !title.trim() || !instruction.trim()} className="primary-button">批准并加入运行</button>
      </div>
    </form>}
  </article>;
}
