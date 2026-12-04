import { RefreshCw, Square, UserRoundCog } from "lucide-react";
import { useRef, useState } from "react";
import { CanvasExecutionFields, canvasAgentLabels, type CanvasExecutionAssignment } from "@/components/work-canvas/CanvasExecutionFields";
import { canvasProviderIssue, useCanvasProviderStatus } from "@/components/work-canvas/CanvasProviderStatus";
import { changeCollaboration, reassignCanvasTask } from "@/lib/work-canvas-api";
import type { CodeProject } from "@/lib/code-repository-types";
import type { CollaborationRun, CollaborationTask } from "@/lib/work-canvas-types";

const attemptLabels: Record<string, string> = { pending: "未领取", failed: "失败", stopped: "已停止", uncertain: "待核对", completed: "已完成" };

export function CanvasTaskActions({ canvasId, run, task, disabled, project, onChange, onReassigned }: {
  canvasId: string;
  run: CollaborationRun;
  task: CollaborationTask;
  disabled?: boolean;
  project?: CodeProject;
  onChange: (run: CollaborationRun) => void;
  onReassigned: (run: CollaborationRun) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showReassignment, setShowReassignment] = useState(false);
  const inFlight = useRef(false);
  const mayStop = (run.status === "running" || run.status === "paused") && !task.stop_requested &&
    (task.status === "running" || task.status === "pending");
  const maySchedule = (run.status === "failed" || run.status === "running" || run.status === "paused") &&
    !run.followups?.some(item => item.node_id === task.node_id && (item.status === "running" || item.status === "uncertain"));
  const mayRetry = maySchedule &&
    (task.status === "failed" || (task.status === "stopped" && task.stop_requested));
  const mayReassign = run.scope !== "lead" && maySchedule && (task.status === "pending" || mayRetry);
  const editing = showReassignment && mayReassign;

  async function submit(action: "stop_task" | "retry") {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    setBusy(true);
    try { onChange(await changeCollaboration(canvasId, run, action, task)); }
    catch (value) { setError(value instanceof Error ? value.message : "任务操作失败。"); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <>
    {!editing && mayStop && <button type="button" disabled={disabled || busy} onClick={() => void submit("stop_task")} className="secondary-button !px-2 !py-1 text-xs text-rose-700">
      <Square size={12} />停止任务
    </button>}
    {!editing && mayRetry && <button type="button" disabled={disabled || busy} onClick={() => void submit("retry")} className="secondary-button !px-2 !py-1 text-xs">
      <RefreshCw size={12} />重试
    </button>}
    {!editing && mayReassign && <button type="button" disabled={disabled || busy} onClick={() => setShowReassignment(true)} className="secondary-button !px-2 !py-1 text-xs">
      <UserRoundCog size={12} />改派
    </button>}
    {editing && <TaskReassignmentForm canvasId={canvasId} run={run} task={task} project={project} disabled={disabled}
      onClose={() => setShowReassignment(false)} onReassigned={updated => { setShowReassignment(false); onReassigned(updated); }} />}
    {error && <span role="alert" className="text-xs text-rose-700">{error}</span>}
    {!!task.previous_attempts?.length && <details className="basis-full text-xs text-slate-700">
      <summary className="cursor-pointer">历史尝试</summary>
      <ul className="mt-1 space-y-1">
        {task.previous_attempts.map(attempt => <li key={attempt.attempt} className="flex flex-wrap items-center gap-x-2">
          <span>第 {attempt.attempt} 次 · {attemptLabels[attempt.status] ?? attempt.status}{attempt.agent && ` · ${canvasAgentLabels[attempt.agent]}`}</span>
          {attempt.session_id && <a href={`/chat?session=${encodeURIComponent(attempt.session_id)}`} className="font-medium text-blue-700 hover:underline">查看原会话</a>}
        </li>)}
      </ul>
    </details>}
  </>;
}

function TaskReassignmentForm({ canvasId, run, task, project, disabled, onClose, onReassigned }: {
  canvasId: string; run: CollaborationRun; task: CollaborationTask; project?: CodeProject; disabled?: boolean;
  onClose: () => void; onReassigned: (run: CollaborationRun) => void;
}) {
  const [assignment, setAssignment] = useState<CanvasExecutionAssignment>({ agent: task.agent });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const attempted = useRef<{ payload: string; id: string } | null>(null);
  const { checks } = useCanvasProviderStatus();
  const issue = canvasProviderIssue(checks, assignment.agent, Boolean(project));

  async function confirm() {
    if (sending.current || disabled || issue) return;
    const input = { attempt: task.attempt, agent: assignment.agent, write_repository_id: assignment.repositoryId };
    const payload = JSON.stringify(input);
    if (attempted.current?.payload !== payload) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
      attempted.current = { payload, id };
    }
    setBusy(true);
    setError("");
    sending.current = true;
    try { onReassigned(await reassignCanvasTask(canvasId, run.id, task.node_id, { ...input, command_id: attempted.current.id })); }
    catch (value) { setError(value instanceof Error ? value.message : "任务改派失败。"); }
    finally { sending.current = false; setBusy(false); }
  }

  return <form aria-label="改派任务" onSubmit={event => { event.preventDefault(); void confirm(); }} className="basis-full space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
    <p className="text-xs text-slate-600">新尝试将使用新的会话，沿用任务说明和依赖。历史尝试可打开原会话。</p>
    <CanvasExecutionFields label="改派" project={project} assignment={assignment} onChange={setAssignment} disabled={busy || disabled} />
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
    <div className="flex justify-end gap-2">
      <button type="button" disabled={busy} onClick={onClose} className="secondary-button">取消</button>
      <button type="submit" disabled={busy || disabled || Boolean(issue)} className="primary-button">{busy ? "正在改派…" : "确认改派"}</button>
    </div>
  </form>;
}
