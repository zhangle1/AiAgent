import { Activity, ArrowUpRight, MessageSquare } from "lucide-react";
import { collaborationAgentLabel, collaborationRunLabel, collaborationTaskLabel } from "@/components/work-canvas/CanvasCollaboration";
import { canFollowup } from "@/components/work-canvas/CanvasCollaborationFollowup";
import type { CollaborationRun, CollaborationTask } from "@/lib/work-canvas-types";

export function CanvasRunSummary({ run, onOpen }: { run: CollaborationRun; onOpen: () => void }) {
  const completed = run.tasks.filter(task => task.status === "completed").length;
  return <section aria-label="当前协同运行" className="flex min-w-0 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
    <span className="shrink-0 rounded-full bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700" role="status">
      {collaborationRunLabel(run)}
    </span>
    <button type="button" onClick={onOpen} title={run.goal} aria-label={`查看协同运行 · ${run.goal}`}
      className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-1 text-left text-xs font-medium text-slate-800 hover:bg-slate-100 hover:text-blue-700">
      <span className="truncate">{run.goal}</span><ArrowUpRight size={13} className="shrink-0" />
    </button>
    {run.scope !== "lead" && <span className="shrink-0 text-xs tabular-nums text-slate-600">完成 {completed}/{run.tasks.length}</span>}
  </section>;
}

export function CanvasRunParticipants({ run, sourceRun, project, onOpenSession, onAddress, onCheckProviders }: {
  run: CollaborationRun;
  sourceRun?: CollaborationRun;
  project?: string;
  onOpenSession: (nodeId: string, sessionId: string) => void;
  onAddress: (run: CollaborationRun, task: CollaborationTask) => void;
  onCheckProviders: () => void;
}) {
  const planningLead = sourceRun?.scope === "lead" ? sourceRun.tasks[0] : undefined;
  const participants = run.tasks.map(task => ({ task, ownerRun: run, lead: run.scope === "lead" ||
    task.session_id === planningLead?.session_id || task.node_id === run.announcement_lead_node_id || task.node_id === run.dependency_lead_node_id }));
  if (sourceRun && planningLead && !participants.some(({ task }) => task.session_id === planningLead.session_id))
    participants.unshift({ task: planningLead, ownerRun: sourceRun, lead: true });

  return <section aria-label="协同参与者" className="rounded-xl border border-slate-200 bg-white">
    <div className="flex items-center gap-2 border-b border-slate-100 px-2.5 py-2 text-xs">
      <h2 className="shrink-0 font-semibold text-slate-800">协同参与者</h2>
      {project && <span title={project} className="min-w-0 truncate text-slate-500">{project}</span>}
      <button type="button" onClick={onCheckProviders} title="检查 Agent 环境" aria-label="检查 Agent 环境"
        className="ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-blue-50 hover:text-blue-700"><Activity size={13} /></button>
    </div>
    <ul className="divide-y divide-slate-100">
      {participants.map(({ task, ownerRun, lead }) => <li key={`${ownerRun.id}:${task.node_id}`} className="flex items-center gap-1 px-1.5 py-1">
        <button type="button" aria-label={`打开原会话 · ${task.title}`} onClick={() => onOpenSession(task.node_id, task.session_id)}
          className="min-w-0 flex-1 rounded-md px-1 py-1 text-left hover:bg-slate-50 hover:text-blue-700">
          <span className="flex items-center gap-1.5 text-xs font-medium text-slate-800">
            {lead && <span className="shrink-0 rounded bg-blue-50 px-1 text-[10px] text-blue-700">Lead</span>}
            <span className="truncate" title={task.title}>{task.title}</span>
          </span>
          <span className="mt-0.5 block text-[11px] text-slate-500">{collaborationAgentLabel(task.agent)} · {collaborationTaskLabel(task)}</span>
        </button>
        {canFollowup(ownerRun, task) && <button type="button" onClick={() => onAddress(ownerRun, task)}
          title="补充指令" aria-label={`补充指令 · ${task.title}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-blue-700 hover:bg-blue-50">
          <MessageSquare size={14} />
        </button>}
      </li>)}
    </ul>
  </section>;
}
