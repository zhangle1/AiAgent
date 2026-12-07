import { ArrowUpRight, GitBranch, ListChecks, Paperclip } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CanvasCollaborationActivity } from "@/components/work-canvas/CanvasCollaborationActivity";
import { canFollowup, CanvasFollowupComposer, CanvasFollowupList, type FollowupTarget } from "@/components/work-canvas/CanvasCollaborationFollowup";
import { CanvasExpectedDeliverableField, CanvasTaskDeliverables } from "@/components/work-canvas/CanvasTaskDeliverables";
import { CanvasTaskActions } from "@/components/work-canvas/CanvasTaskActions";
import { CanvasTaskHandoffs } from "@/components/work-canvas/CanvasTaskHandoffs";
import { CanvasSubtaskProposals } from "@/components/work-canvas/CanvasSubtaskProposals";
import { canvasProviderIssue, useCanvasProviderStatus } from "@/components/work-canvas/CanvasProviderStatus";
import { canvasAgentLabels as agentLabels } from "@/components/work-canvas/CanvasExecutionFields";
import { CanvasMaterialList, CanvasMaterialPicker, CanvasRunMaterials, materialKey } from "@/components/work-canvas/CanvasMaterialPicker";
import type { CodeProject } from "@/lib/code-repository-types";
import type { SessionSummary } from "@/lib/session-api";
import { approveCollaboration, changeCollaboration, getCollaborationLeadDraft, listCollaborationRuns, publishCollaborationAnnouncement, reviseCanvasMaterials, reviseCollaborationGoal } from "@/lib/work-canvas-api";
import type { CanvasDispatchCapacity, CanvasMaterialSnapshot, CollaborationAction, CollaborationApproval, CollaborationRun, CollaborationScope, CollaborationTask, NodeExecutionAgent, WorkCanvasNode, WorkCanvasSnapshot } from "@/lib/work-canvas-types";
import type { CollaborationProjectTaskDraft } from "@/lib/work-canvas-types";

const scopeLabels: Record<CollaborationScope, string> = { lead: "交给 Lead 拟方案", team: "交给团队", node: "交给单个节点" };
type ComposerScope = CollaborationScope | "announcement" | "followup" | "revise_goal";
type GoalEdit = { runId: string; version: number; text: string };
type MaterialEdit = { runId: string; version: number; items: CanvasMaterialSnapshot[] };
export type CanvasCollaborationPanel = { runId: string } & (
  { tab: "tasks" | "activity"; noteNodeId?: string } | { tab: "followup"; nodeId: string; attempt: number }
);
const statusLabels: Record<CollaborationRun["status"] | "pending", string> = {
  pending: "待调度", running: "运行中", paused: "已暂停派单", stopping: "正在停止", stopped: "已停止",
  failed: "失败", uncertain: "待核对", completed: "待验收", accepted: "已验收",
};
const newLeadId = "new:lead";

type PlanningNode = Pick<WorkCanvasNode, "id" | "role" | "agent"> & {
  session: Pick<SessionSummary, "title" | "project_id" | "project_name" | "agent">;
};

function agentForNode(node: PlanningNode) {
  return node.agent ?? node.session.agent?.toLowerCase() ?? "default";
}

export function collaborationTaskLabel({ status, delivery_stage, stop_requested }: CollaborationTask) {
  if (status === "running") {
    if (stop_requested) return "正在停止";
    if (delivery_stage === "started") return "运行中";
    if (delivery_stage === "waiting_provider") return "等待 Agent 执行名额";
    if (delivery_stage === "preparing") return "正在准备会话";
    if (delivery_stage === "accepted") return "已接收，等待执行";
    return "正在派单";
  }
  return status === "completed" ? "已完成" : statusLabels[status];
}

export function collaborationTaskExecuting(task: CollaborationTask) {
  return task.status === "running" && task.delivery_stage === "started" && !task.stop_requested;
}

export function collaborationAgentLabel(agent: NodeExecutionAgent) { return agentLabels[agent]; }

export function canvasTaskDependencies(run: CollaborationRun, task: CollaborationTask) {
  return run.tasks.filter(source => task.depends_on.includes(source.node_id));
}

function TaskWaitingFor({ run, task }: { run: CollaborationRun; task: CollaborationTask }) {
  const waiting = canvasTaskDependencies(run, task).filter(source => source.status !== "completed");
  return task.status === "pending" && waiting.length > 0 ? <p className="mt-1 text-xs text-slate-600">
    等待 {waiting.map(source => `${source.title}（${collaborationTaskLabel(source)}）`).join("、")}
  </p> : null;
}

const defaultTeamArea = "团队资料";

type Draft = {
  goal: string;
  scope: CollaborationScope;
  selected: string[];
  instructions: Record<string, string>;
  expectedDeliverables?: Record<string, string>;
  areas?: Record<string, string>;
  readAreas?: Record<string, string[]>;
  dependencies?: Record<string, string[]>;
  sourceRunId?: string;
  acceptance?: string;
  maxParallelTasks?: number;
  announcementLeadNodeId?: string;
  dependencyLeadNodeId?: string;
  omittedNodes?: number;
  writeRepositories?: Record<string, number | undefined>;
  projectTasks?: CollaborationProjectTaskDraft;
  newLeadProjectId?: number | null;
  proposedTasks?: { projectId: number; tasks: Array<{ id: string; title: string }> };
  agents?: Record<string, NodeExecutionAgent>;
};

function leadReady(run: CollaborationRun) {
  return run.scope === "lead" && (run.status === "completed" || run.status === "accepted");
}

export function collaborationRunLabel(run: CollaborationRun) {
  if (run.status === "failed" && run.tasks.some(task => task.stop_requested && task.status === "stopped") &&
    !run.tasks.some(task => task.status === "failed")) return "有任务已停止";
  return leadReady(run) ? "方案已生成" : statusLabels[run.status];
}

function selectedDependencies(draft: Draft, nodeId: string) {
  const sources = draft.dependencies?.[nodeId] ?? [];
  return sources.filter(id => draft.selected.includes(id));
}

function taskArea(draft: Draft, nodeId: string) {
  return draft.areas?.[nodeId]?.trim() || defaultTeamArea;
}

function mergeRuns(current: CollaborationRun[], incoming: CollaborationRun[]) {
  const combined = new Map(current.map(run => [run.id, run]));
  for (const run of incoming) {
    const previous = combined.get(run.id);
    if (!previous || previous.version < run.version || (previous.version === run.version &&
      (Boolean(previous.current_announcement) !== Boolean(run.current_announcement) ||
        Boolean(previous.acceptance_receipt) !== Boolean(run.acceptance_receipt) ||
        (previous.followups?.length ?? 0) !== (run.followups?.length ?? 0) ||
        (previous.subtask_proposals?.length ?? 0) !== (run.subtask_proposals?.length ?? 0) ||
        previous.tasks.some((task, index) => (task.previous_attempts?.length ?? 0) !== (run.tasks[index]?.previous_attempts?.length ?? 0)) ||
        previous.tasks.some((task, index) => (task.handoffs?.length ?? 0) !== (run.tasks[index]?.handoffs?.length ?? 0)) ||
        (previous.area_notes?.length ?? 0) !== (run.area_notes?.length ?? 0) ||
        previous.planning_lead?.run_id !== run.planning_lead?.run_id ||
        previous.tasks.some((task, index) => task.area !== run.tasks[index]?.area || task.expected_deliverable !== run.tasks[index]?.expected_deliverable ||
          (task.deliverables?.length ?? 0) !== (run.tasks[index]?.deliverables?.length ?? 0) ||
          Boolean(task.write_artifact) !== Boolean(run.tasks[index]?.write_artifact)) ||
        previous.materials_version !== run.materials_version ||
        previous.materials?.map(item => item.reference.snapshot_sha256).join(",") !== run.materials?.map(item => item.reference.snapshot_sha256).join(",")))) combined.set(run.id, run);
  }
  const next = [...combined.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30);
  return next.length === current.length && next.every((run, index) => run === current[index]) ? current : next;
}

export function collaborationRunActive(run: CollaborationRun) {
  return run.status === "running" || run.status === "stopping" || run.status === "paused";
}

export function CanvasCollaboration({ canvas, projects, sessions, selectedId, onAddSession, onOpenSession, onRunsChange, onCapacityChange, onShowRun, openPanel, onPanelOpened, projectTaskDraft, onProjectTaskDraftOpened, onTaskNodesApproved, updatedRun }: {
  canvas: WorkCanvasSnapshot;
  projects: CodeProject[];
  sessions: SessionSummary[];
  selectedId: string | null;
  onAddSession: () => void;
  onOpenSession: (nodeId: string, sessionId: string) => void;
  onRunsChange: (canvasId: string, runs: CollaborationRun[]) => void;
  onCapacityChange: (capacity: CanvasDispatchCapacity | null) => void;
  onShowRun: (runId: string) => void;
  openPanel?: CanvasCollaborationPanel;
  onPanelOpened: () => void;
  projectTaskDraft?: CollaborationProjectTaskDraft;
  onProjectTaskDraftOpened: () => void;
  onTaskNodesApproved: (run: CollaborationRun) => void;
  updatedRun?: CollaborationRun;
}) {
  const [goal, setGoal] = useState("");
  const [scope, setScope] = useState<ComposerScope>("lead");
  const [announcement, setAnnouncement] = useState("");
  const [announcementRunId, setAnnouncementRunId] = useState("");
  const [goalEdit, setGoalEdit] = useState<GoalEdit | null>(null);
  const [acceptanceNote, setAcceptanceNote] = useState<{ runId: string; text: string } | null>(null);
  const [followupTarget, setFollowupTarget] = useState<FollowupTarget | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [materialDraft, setMaterialDraft] = useState<CanvasMaterialSnapshot[]>([]);
  const [materialEdit, setMaterialEdit] = useState<MaterialEdit | null>(null);
  const [returnToPlan, setReturnToPlan] = useState(false);
  const [runs, setRuns] = useState<CollaborationRun[]>([]);
  const [capacity, setCapacity] = useState<CanvasDispatchCapacity | null>(null);
  const [view, setView] = useState<"plan" | "runs" | "materials" | "revise-materials" | null>(null);
  const [runView, setRunView] = useState<"tasks" | "activity">("tasks");
  const [noteNodeId, setNoteNodeId] = useState<string>();
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [busy, setBusy] = useState(false);
  const { checks, check } = useCanvasProviderStatus();
  const dialog = useRef<HTMLDialogElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const attempted = useRef<{ json: string; id: string } | null>(null);
  const attemptedAnnouncement = useRef<{ runId: string; text: string; id: string } | null>(null);
  const attemptedGoal = useRef<{ draft: string; id: string } | null>(null);
  const attemptedMaterials = useRef<{ draft: string; id: string } | null>(null);
  const shouldPoll = view === "plan" || view === "runs" || view === "revise-materials" || runs.some(collaborationRunActive);
  const run = runs.find(item => item.id === runId) ?? runs[0];
  const materialRun = runs.find(item => item.id === materialEdit?.runId);
  const outdatedMaterials = materialEdit && materialRun && materialEdit.version !== (materialRun.materials_version ?? 1);
  const materialsChanged = materialEdit && materialRun && JSON.stringify(materialEdit.items.map(item => item.reference)) !==
    JSON.stringify((materialRun.materials ?? []).map(item => item.reference));
  const pendingSubtasks = run?.subtask_proposals?.filter(proposal => proposal.status === "pending").length ?? 0;
  const announcementRuns = runs.filter(canPublishAnnouncement);
  const announcementRun = announcementRuns.find(item => item.id === announcementRunId);
  const publishing = scope === "announcement";
  const revisingGoal = scope === "revise_goal";
  const goalRuns = runs.filter(canReviseGoal);
  const editedRun = goalRuns.find(item => item.id === goalEdit?.runId);
  const goalChanged = editedRun && goalEdit && (editedRun.goal_version ?? 1) !== goalEdit.version;
  const canSaveGoal = editedRun && goalEdit?.text.trim() && (goalChanged || goalEdit.text.trim() !== editedRun.goal);
  const editingRun = publishing || revisingGoal;
  const composingFollowup = scope === "followup";
  const hasFollowupTargets = runs.some(run => run.tasks.some(task => canFollowup(run, task)));
  const canvasId = canvas.id;
  const canCheckCodex = view === "plan" && (draft?.newLeadProjectId !== undefined || Boolean(draft?.projectTasks || draft?.proposedTasks) ||
    canvas.nodes.some(node => agentForNode(node) === "codex"));
  const canCheckDeepSeek = view === "plan" && (canvas.nodes.some(node => agentForNode(node) === "deepseek-harness") || Boolean(draft?.proposedTasks));
  const providerChatUsage = capacity ? [
    capacity.codex_chat_sessions ? `Codex ${capacity.codex_chat_sessions}/${capacity.codex_limit}` : "",
    capacity.deepseek_chat_sessions ? `DeepSeek Harness ${capacity.deepseek_chat_sessions}/${capacity.deepseek_limit}` : "",
  ].filter(Boolean).join(" · ") : "";
  const leadProjects = projects.filter(project => canvas.scope_project_id == null || canvas.scope_project_id === project.id);
  const nodeIssue = (node: PlanningNode) => canvasProviderIssue(checks, agentForNode(node), Boolean(node.session.project_id));

  useEffect(() => {
    if (canCheckCodex) check("codex");
    if (canCheckDeepSeek) check("deepseek-harness");
  }, [canCheckCodex, canCheckDeepSeek, check]);

  useEffect(() => {
    const abort = new AbortController();
    let fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const next = await listCollaborationRuns(canvasId, abort.signal);
        if (!abort.signal.aborted) {
          setHistoryError("");
          setRuns(current => mergeRuns(current, next.runs));
          setCapacity(next.capacity ?? null);
          onCapacityChange(next.capacity ?? null);
        }
      } catch (value) {
        if (!abort.signal.aborted) {
          setHistoryError(value instanceof Error ? value.message : "无法读取协同运行。");
          setCapacity(null);
          onCapacityChange(null);
        }
      } finally { fetching = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, shouldPoll ? 2000 : 10000);
    window.addEventListener("focus", refresh);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [canvasId, shouldPoll, onCapacityChange]);

  useEffect(() => { onRunsChange(canvasId, runs); }, [canvasId, onRunsChange, runs]);
  useEffect(() => {
    if (updatedRun) setRuns(current => mergeRuns(current, [updatedRun]));
  }, [updatedRun]);
  useEffect(() => {
    if (!openPanel) return;
    setError("");
    setRunId(openPanel.runId);
    if (openPanel.tab === "followup") {
      setFollowupTarget({ runId: openPanel.runId, nodeId: openPanel.nodeId, attempt: openPanel.attempt });
      setScope("followup");
      setView(null);
    } else {
      setRunView(openPanel.tab);
      setNoteNodeId(openPanel.noteNodeId);
      setView("runs");
    }
    onPanelOpened();
  }, [openPanel, onPanelOpened]);
  useEffect(() => {
    if (!projectTaskDraft) return;
    setDraft({ goal: projectTaskDraft.goal, scope: "team", projectTasks: projectTaskDraft,
      selected: projectTaskDraft.tasks.map(task => task.node_id),
      instructions: Object.fromEntries(projectTaskDraft.tasks.map(task => [task.node_id, task.instruction])), dependencies: {},
    });
    setMaterialDraft([]);
    setError("");
    setView("plan");
    onProjectTaskDraftOpened();
  }, [projectTaskDraft, onProjectTaskDraftOpened]);

  useEffect(() => {
    const element = dialog.current;
    if (view && element && !element.open) element.showModal();
    if (!view && element?.open) element.close();
  }, [view]);

  function openPlan() {
    if (scope === "announcement" || scope === "followup" || scope === "revise_goal") return;
    if (draft?.goal !== goal.trim() || draft.scope !== scope || draft.projectTasks || draft.proposedTasks) {
      if (scope === "lead" && canvas.nodes.length === 0) {
        setDraft({ goal: goal.trim(), scope, selected: [newLeadId], newLeadProjectId: leadProjects.length === 1 ? leadProjects[0].id : null,
          instructions: { [newLeadId]: "根据目标拟定分工、依赖关系和验收条件。" },
        });
        setError("");
        setView("plan");
        return;
      }
      const eligible = canvas.nodes.filter(node => !nodeIssue(node));
      const target = canvas.nodes.find(node => node.id === selectedId) ?? eligible[0];
      const candidates = scope === "team"
        ? eligible.filter(node => (node.session.project_id ?? null) === (target?.session.project_id ?? null)).slice(0, 10)
        : target ? [target] : [];
      setDraft({
        goal: goal.trim(),
        scope,
        selected: candidates.map(node => node.id),
        instructions: Object.fromEntries(canvas.nodes.map(node => [node.id,
          scope === "lead" ? "根据目标拟定分工、依赖关系和验收条件。" : node.role || "根据目标完成本节点任务并说明结果。"])),
      });
    }
    setError("");
    setView("plan");
  }

  async function approve(plan: Draft) {
    if (inFlight.current) return;
    const assignedAreas = new Set(plan.selected.map(nodeId => taskArea(plan, nodeId)));
    const approval: Omit<CollaborationApproval, "command_id"> = {
      goal: plan.goal, scope: plan.scope,
      tasks: plan.selected.map(nodeId => {
        const source = plan.projectTasks?.tasks.find(task => task.node_id === nodeId);
        const area = plan.scope === "team" ? taskArea(plan, nodeId) : undefined;
        const readAreas = area ? plan.readAreas?.[nodeId]?.filter(name => name !== area && assignedAreas.has(name)) : undefined;
        return { node_id: nodeId, instruction: plan.instructions[nodeId].trim(),
          expected_deliverable: plan.expectedDeliverables?.[nodeId]?.trim() || undefined,
          area, read_areas: readAreas?.length ? readAreas : undefined,
          depends_on: plan.scope === "team" ? selectedDependencies(plan, nodeId) : undefined,
          write_repository_id: plan.writeRepositories?.[nodeId], agent: plan.agents?.[nodeId],
          project_task_id: source?.project_task_id, task_snapshot_sha256: source?.task_snapshot_sha256 };
      }),
      source_run_id: plan.sourceRunId,
      area_files: plan.scope === "team" ? true : undefined,
      max_parallel_tasks: plan.scope === "team" ? plan.maxParallelTasks : undefined,
      new_lead_project_id: plan.newLeadProjectId ?? undefined,
      announcement_lead_node_id: plan.announcementLeadNodeId,
      dependency_lead_node_id: plan.dependencyLeadNodeId,
      acceptance: plan.acceptance?.trim() || undefined,
      materials: materialDraft.length || plan.sourceRunId ? materialDraft.map(item => item.reference) : undefined,
    };
    await submit(async () => {
      const json = JSON.stringify(approval);
      if (attempted.current?.json !== json) {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        attempted.current = { json, id };
      }
      const result = await approveCollaboration(canvasId, { ...approval, command_id: attempted.current.id });
      setRuns(current => mergeRuns(current, [result]));
      if (plan.projectTasks || plan.proposedTasks) onTaskNodesApproved(result);
      setRunId(result.id);
      setDraft(null);
      setMaterialDraft([]);
      setGoal("");
      attempted.current = null;
      setRunView("tasks");
      setView("runs");
    });
  }

  async function submit(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (value) { setError(value instanceof Error ? value.message : "操作失败。"); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function change(action: CollaborationAction) {
    if (!run) return;
    const note = action === "accept" && acceptanceNote?.runId === run.id ? acceptanceNote.text.trim() : undefined;
    void submit(async () => {
      const updated = await changeCollaboration(canvasId, run, action, undefined, note || undefined);
      setRuns(current => mergeRuns(current, [updated]));
      if (action === "accept") setAcceptanceNote(null);
    });
  }

  function focusAnnouncement(run: CollaborationRun) {
    if (busy) return;
    setAnnouncementRunId(run.id);
    setScope("announcement");
    setError("");
    setView(null);
    window.requestAnimationFrame(() => composer.current?.focus());
  }

  function focusFollowup(run: CollaborationRun, task: CollaborationTask) {
    if (busy) return;
    setFollowupTarget({ runId: run.id, nodeId: task.node_id, attempt: task.attempt });
    setScope("followup");
    setError("");
    setView(null);
  }

  function selectGoalRun(target: CollaborationRun | undefined) {
    setGoalEdit(current => !target ? null : current?.runId === target.id ? current : {
      runId: target.id, version: target.goal_version ?? 1, text: target.goal,
    });
  }

  function focusGoalRevision(target: CollaborationRun) {
    if (busy) return;
    selectGoalRun(target);
    setScope("revise_goal");
    setError("");
    setView(null);
    window.requestAnimationFrame(() => composer.current?.focus());
  }

  function showFollowupReceipt(updated: CollaborationRun) {
    setRuns(current => mergeRuns(current, [updated]));
    setRunId(updated.id);
    setRunView("tasks");
    setView("runs");
  }

  function chooseScope(value: ComposerScope) {
    if (value === "announcement" && !announcementRunId && announcementRuns.length === 1)
      setAnnouncementRunId(announcementRuns[0].id);
    if (value === "revise_goal" && !editedRun && goalRuns.length === 1) selectGoalRun(goalRuns[0]);
    setScope(value);
    setError("");
  }

  function submitComposer() {
    if (revisingGoal) {
      if (!goalEdit || !canSaveGoal) return;
      const revision = { ...goalEdit, text: goalEdit.text.trim() };
      void submit(async () => {
        const draft = JSON.stringify(revision);
        if (attemptedGoal.current?.draft !== draft) {
          const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
          attemptedGoal.current = { draft, id };
        }
        const updated = await reviseCollaborationGoal(canvasId, revision.runId, attemptedGoal.current.id, revision.version, revision.text);
        setRuns(current => mergeRuns(current, [updated]));
        setGoalEdit({ runId: updated.id, version: updated.goal_version ?? 1, text: updated.goal });
        attemptedGoal.current = null;
        setRunId(updated.id);
        setRunView("activity");
        setView("runs");
      });
      return;
    }
    if (!publishing) {
      if (goal.trim()) openPlan();
      return;
    }
    const text = announcement.trim();
    if (!text || !announcementRun) return;
    const target = announcementRun.id;
    void submit(async () => {
      if (attemptedAnnouncement.current?.runId !== target || attemptedAnnouncement.current.text !== text) {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        attemptedAnnouncement.current = { runId: target, text, id };
      }
      const updated = await publishCollaborationAnnouncement(canvasId, target, attemptedAnnouncement.current.id, text);
      setRuns(current => mergeRuns(current, [updated]));
      setRunId(target);
      setAnnouncement("");
      attemptedAnnouncement.current = null;
      setRunView("activity");
      setView("runs");
    });
  }

  function loadLeadDraft(source: CollaborationRun) {
    void submit(async () => {
      const plan = await getCollaborationLeadDraft(canvasId, source.id);
      const proposedTasks = plan.new_tasks_project_id == null ? undefined : {
        projectId: plan.new_tasks_project_id,
        tasks: plan.tasks.map(task => ({ id: task.node_id, title: task.title ?? task.node_id })),
      };
      const usable = new Set((proposedTasks?.tasks ?? canvas.nodes).map(node => node.id));
      const tasks = plan.tasks.filter(task => usable.has(task.node_id));
      setGoal(plan.goal);
      setScope("team");
      setMaterialDraft(plan.materials ?? []);
      setDraft({
        goal: plan.goal, scope: "team", sourceRunId: plan.source_run_id, acceptance: plan.acceptance ?? "", proposedTasks,
        selected: tasks.map(task => task.node_id), omittedNodes: plan.tasks.length - tasks.length,
        instructions: Object.fromEntries(tasks.map(task => [task.node_id, task.instruction])),
        expectedDeliverables: Object.fromEntries(tasks.map(task => [task.node_id, task.expected_deliverable ?? ""])),
        areas: Object.fromEntries(tasks.map(task => [task.node_id, task.area ?? ""])),
        readAreas: Object.fromEntries(tasks.map(task => [task.node_id, task.read_areas ?? []])),
        dependencies: Object.fromEntries(tasks.map(task => [task.node_id, (task.depends_on ?? []).filter(id => usable.has(id))])),
      });
      setView("plan");
    });
  }

  function editDependency(plan: Draft, nodeId: string, sourceId: string, checked: boolean) {
    const dependencies = Object.fromEntries(plan.selected.map(id => [id, selectedDependencies(plan, id)]));
    dependencies[nodeId] = checked ? [...dependencies[nodeId], sourceId] : dependencies[nodeId].filter(id => id !== sourceId);
    setDraft({ ...plan, dependencies });
  }

  const picked = new Set(draft?.selected ?? []);
  const projectTasks = draft?.projectTasks;
  const proposedTasks = draft?.proposedTasks;
  const creatingLead = draft?.newLeadProjectId !== undefined;
  const planningNodes: PlanningNode[] = creatingLead
    ? [{ id: newLeadId, agent: "codex", session: { title: "画布 Lead", project_id: draft.newLeadProjectId } }]
    : proposedTasks ? proposedTasks.tasks.map(task => ({ id: task.id, agent: draft?.agents?.[task.id] ?? "codex",
      session: { title: task.title, project_id: proposedTasks.projectId },
    }))
    : projectTasks
    ? projectTasks.tasks.map(task => ({ id: task.node_id, agent: "codex", session: {
      title: task.title, project_id: projectTasks.project_id,
    } }))
    : canvas.nodes;
  const activeNodes = planningNodes.filter(node => picked.has(node.id));
  const draftAreas = draft?.scope === "team" ? Array.from(new Set(draft.selected.map(id => taskArea(draft, id)))) : [];
  const projectCount = new Set(activeNodes.map(node => node.session.project_id ?? null)).size;
  const mayApprove = draft?.goal.trim() && (!creatingLead || Boolean(draft.newLeadProjectId)) && picked.size > 0 && projectCount === 1 && activeNodes.length === picked.size &&
    activeNodes.every(node => !nodeIssue(node) && draft.instructions[node.id]?.trim());
  const openHistory = () => { setError(""); setView("runs"); };
  const close = () => {
    if (busy) return;
    if (view === "revise-materials") {
      setMaterialEdit(null);
      setError("");
      setView("runs");
    } else setView(view === "materials" && returnToPlan ? "plan" : null);
  };
  const openMaterials = (fromPlan: boolean) => { setReturnToPlan(fromPlan); setError(""); setView("materials"); };
  const removeMaterial = (key: string) => setMaterialDraft(current => current.filter(item => materialKey(item.reference) !== key));
  const materialProject = (draft ? planningNodes.find(node => node.id === draft.selected[0]) : canvas.nodes.find(node => node.id === selectedId))
    ?.session.project_id ?? canvas.scope_project_id ?? undefined;
  function openMaterialRevision(target: CollaborationRun) {
    setMaterialEdit({ runId: target.id, version: target.materials_version ?? 1, items: target.materials ?? [] });
    setError("");
    setView("revise-materials");
  }

  function saveMaterialRevision() {
    if (!materialEdit || !materialRun || outdatedMaterials || !materialsChanged || !canReviseGoal(materialRun)) return;
    const body = { materials_version: materialEdit.version, materials: materialEdit.items.map(item => item.reference) };
    const fingerprint = JSON.stringify([materialEdit.runId, body]);
    void submit(async () => {
      if (attemptedMaterials.current?.draft !== fingerprint) {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        attemptedMaterials.current = { draft: fingerprint, id };
      }
      const updated = await reviseCanvasMaterials(canvasId, materialEdit.runId, { command_id: attemptedMaterials.current.id, ...body });
      setRuns(current => mergeRuns(current, [updated]));
      setMaterialEdit(null);
      attemptedMaterials.current = null;
      setRunView("activity");
      setView("runs");
    });
  }

  const scopeControl = <select aria-label="指令范围" value={scope} disabled={busy} onChange={event => chooseScope(event.target.value as ComposerScope)}
    className="max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700">
    {Object.entries(scopeLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
    <option value="revise_goal" disabled={!goalRuns.length && !revisingGoal}>修订运行目标</option>
    <option value="announcement" disabled={!announcementRuns.length && !publishing}>发布团队公告</option>
    <option value="followup" disabled={!hasFollowupTargets && !composingFollowup}>给 Agent 补充指令</option>
  </select>;
  return (
    <>
      <div className="shrink-0 border-t border-slate-200 bg-white px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <label htmlFor={composingFollowup ? "canvas-followup-text" : "canvas-collaboration-goal"} className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900"><GitBranch size={15} className="text-blue-600" />协同指令</label>
          <button type="button" onClick={openHistory} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"><ListChecks size={15} />协同运行{runs.some(collaborationRunActive) && <span className="h-2 w-2 rounded-full bg-blue-500" aria-label="有活动运行" />}</button>
        </div>
        <form hidden={composingFollowup} onSubmit={event => { event.preventDefault(); submitComposer(); }}>
        <textarea ref={composer} id="canvas-collaboration-goal" rows={2} maxLength={publishing ? 2000 : 8000}
          value={revisingGoal ? goalEdit?.text ?? "" : publishing ? announcement : goal} disabled={editingRun && (busy || (revisingGoal && !editedRun))}
          onChange={event => {
            if (revisingGoal && goalEdit) setGoalEdit({ ...goalEdit, text: event.target.value });
            else if (publishing) setAnnouncement(event.target.value);
            else setGoal(event.target.value);
          }} onKeyDown={event => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submitComposer();
          }
        }} placeholder={revisingGoal ? "选择运行后修订目标" : publishing ? "输入团队公告，后续领取任务时会读取这条公告" : "输入目标，例如梳理报工逻辑并给出验收清单"} className="mt-1 block min-h-10 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100" />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!composingFollowup && scopeControl}
            {!editingRun && (projectTasks || proposedTasks) && <button type="button" disabled={busy} onClick={() => { setError(""); setView("plan"); }} className="secondary-button !px-2 !py-1.5 text-xs">{proposedTasks ? "继续核对 Lead 方案" : "继续核对任务草稿"}</button>}
            {!editingRun && <button type="button" disabled={busy} onClick={() => openMaterials(false)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50">
              <Paperclip size={13} />引用资料{materialDraft.length > 0 && ` · ${materialDraft.length}`}
            </button>}
            {publishing && <select aria-label="公告所属协同运行" value={announcementRun?.id ?? ""} disabled={busy || !announcementRuns.length}
              onChange={event => setAnnouncementRunId(event.target.value)}
              className="max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 sm:max-w-xs">
              <option value="">{announcementRuns.length ? "选择团队运行" : "暂无活动团队运行"}</option>
              {announcementRuns.map(item => <option key={item.id} value={item.id}>{item.goal.slice(0, 60)}</option>)}
            </select>}
            {revisingGoal && <select aria-label="修订目标所属运行" value={editedRun?.id ?? ""} disabled={busy || !goalRuns.length}
              onChange={event => selectGoalRun(goalRuns.find(item => item.id === event.target.value))}
              className="max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 sm:max-w-xs">
              <option value="">{goalRuns.length ? "选择运行" : "暂无含待领取任务的运行"}</option>
              {goalRuns.map(item => <option key={item.id} value={item.id}>{item.goal.slice(0, 60)}</option>)}
            </select>}
          </div>
          <button type="submit" className="primary-button !px-3 !py-1.5 text-xs"
            disabled={busy || (revisingGoal ? !canSaveGoal : publishing ? !announcement.trim() || !announcementRun : !goal.trim())}>
            {revisingGoal ? (busy ? "正在保存…" : "保存修订") : publishing ? (busy ? "正在发布…" : "发布公告") : scope === "lead" ? "选择 Lead" : "核对分工"}
          </button>
        </div>
        {revisingGoal && <p className="mt-2 text-xs text-slate-600">待领取任务会在已批准的分工、权限和验收条件内采用新目标。</p>}
        {revisingGoal && goalChanged && goalEdit && <div className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
          <p className="whitespace-pre-wrap break-words">当前目标 v{editedRun.goal_version ?? 1} · {editedRun.goal}</p>
          <button type="button" disabled={busy} className="mt-1 underline" onClick={() => setGoalEdit({ ...goalEdit, version: editedRun.goal_version ?? 1 })}>保留草稿并确认当前版本</button>
        </div>}
        {editingRun && !view && error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}
        </form>
        <CanvasFollowupComposer canvasId={canvasId} visible={composingFollowup} runs={runs} target={followupTarget}
          onTarget={setFollowupTarget} onReceipt={showFollowupReceipt} scopeControl={composingFollowup ? scopeControl : null} />
      </div>
      <dialog ref={dialog} aria-labelledby="canvas-collaboration-title" onCancel={event => { event.preventDefault(); close(); }} className="m-auto max-h-[85dvh] w-[min(640px,calc(100%-2rem))] overflow-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/40">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
          <h2 id="canvas-collaboration-title" className="font-semibold">{view === "revise-materials" ? "修订运行资料" : view === "materials" ? "引用运行资料" : view === "plan" ? draft?.scope === "lead" ? creatingLead ? "让 Lead 拟定方案" : "选择 Lead 会话" : "核对协同分工" : "协同运行"}</h2>
          <button type="button" className="secondary-button" onClick={close} disabled={busy}>关闭</button>
        </header>
        <div className="space-y-4 px-5 py-4">
          {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
          {view === "materials" && <CanvasMaterialPicker canvasId={canvasId} projects={projects} sessions={sessions} initialProjectId={materialProject}
            items={materialDraft} onItems={setMaterialDraft} onDone={close} />}
          {view === "revise-materials" && materialEdit && <>
            <p className="text-sm text-slate-700">基于资料 v{materialEdit.version}。批准后，待领取的任务会采用新版本。已领取的任务继续使用原版本。</p>
            {outdatedMaterials && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
              <span>运行资料已更新到 v{materialRun.materials_version}。</span>
              <button type="button" disabled={busy} onClick={() => openMaterialRevision(materialRun)} className="secondary-button">载入最新版本</button>
            </div>}
            {materialRun && !canReviseGoal(materialRun) && <p role="status" className="text-sm text-slate-600">已有任务领取完毕或运行已结束。</p>}
            <fieldset disabled={busy}>
              <CanvasMaterialPicker canvasId={canvasId} projects={projects} sessions={sessions} initialProjectId={materialRun?.tasks[0]?.project_id}
                run={{ canvasId, runId: materialEdit.runId }} items={materialEdit.items}
                onItems={items => setMaterialEdit({ ...materialEdit, items })} />
            </fieldset>
            <div className="flex justify-end">
              <button type="button" disabled={busy || !materialRun || !canReviseGoal(materialRun) || outdatedMaterials || !materialsChanged}
                onClick={saveMaterialRevision} className="primary-button">批准资料修订</button>
            </div>
          </>}
          {view === "plan" && draft && (
            <>
              {projectTasks || proposedTasks ? <label className="block text-sm font-medium">协同目标
                <textarea rows={3} maxLength={8000} disabled={busy} value={draft.goal} onChange={event => setDraft({ ...draft, goal: event.target.value })}
                  className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-normal" />
              </label> : <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-sm">{draft.goal}</p>}
              {creatingLead && <label className="block text-sm font-medium">Lead 所属项目
                <select value={draft.newLeadProjectId ?? ""} disabled={busy} onChange={event => setDraft({ ...draft, newLeadProjectId: Number(event.target.value) || null })}
                  className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal">
                  <option value="">{leadProjects.length ? "选择项目" : "暂无可用项目"}</option>
                  {leadProjects.map(project => <option key={project.id} value={project.id}>{project.display_name || project.name}</option>)}
                </select>
              </label>}
              <p className="text-xs text-slate-600">{projectTasks || proposedTasks ? "批准后为所选任务创建会话和节点，再按依赖派单。" : creatingLead
                ? "Codex 将以只读方式拟定任务。执行节点会在你批准方案后创建。" : draft.scope === "lead"
                ? "Lead 将根据同项目会话拟定任务、依赖和验收条件。团队分工需要你确认后才会执行。"
                : "批准后排队执行。选了隔离修改的 Codex 任务会使用独立仓库副本。"}</p>
              {draft.sourceRunId && <p className="text-xs text-blue-700">已载入 Lead 方案。可以修改分工后再批准。</p>}
              {!!draft.omittedNodes && <p role="status" className="text-xs text-amber-800">有 {draft.omittedNodes} 个建议节点已不可选，请核对分工。</p>}
              {projectCount > 1 && <p className="text-xs text-rose-700">请选择同一项目的会话节点。</p>}
              {canCheckCodex && checks.codex?.phase === "checking" && <p role="status" className="text-xs text-slate-600">正在检查 Codex 启动器。</p>}
              {canCheckCodex && checks.codex?.phase === "failed" && <p role="status" className="text-xs text-slate-600">未能确认 Codex 启动器状态，可重新检查。</p>}
              {(canCheckCodex || canCheckDeepSeek) && <button type="button" className="secondary-button" disabled={busy ||
                (canCheckCodex && checks.codex?.phase === "checking") || (canCheckDeepSeek && checks["deepseek-harness"]?.phase === "checking")}
                onClick={() => { if (canCheckCodex) check("codex", true); if (canCheckDeepSeek) check("deepseek-harness", true); }}>重新检查 Agent 环境</button>}
              {planningNodes.length === 0 && <button type="button" className="secondary-button" onClick={() => { close(); onAddSession(); }}>添加会话节点</button>}
              <div className="space-y-2">
                {planningNodes.map(node => {
                  const issue = nodeIssue(node);
                  const agent = agentForNode(node);
                  const repositories = draft.scope !== "lead" && agent === "codex" ? projects.find(project => project.id === node.session.project_id)?.repositories : undefined;
                  const dependencies = selectedDependencies(draft, node.id);
                  return <div key={node.id} className="rounded-lg border border-slate-200 p-3">
                    <label className="flex cursor-pointer items-start gap-2 text-sm font-medium">
                      <input type={draft.scope === "team" ? "checkbox" : "radio"} name="canvas-collaboration-node" checked={picked.has(node.id)} disabled={busy || (!picked.has(node.id) && (!!issue || picked.size === 10))} onChange={() => setDraft({
                        ...draft,
                        selected: draft.scope !== "team" ? [node.id] : picked.has(node.id) ? draft.selected.filter(id => id !== node.id) : [...draft.selected, node.id],
                        announcementLeadNodeId: picked.has(node.id) && draft.announcementLeadNodeId === node.id ? undefined : draft.announcementLeadNodeId,
                        dependencyLeadNodeId: picked.has(node.id) && draft.dependencyLeadNodeId === node.id ? undefined : draft.dependencyLeadNodeId,
                        instructions: { ...draft.instructions, [node.id]: draft.instructions[node.id] || node.role || "根据目标完成本节点任务并说明结果。" },
                      })} className="mt-0.5" />
                      <span>{node.session.title} <small className="ml-1 font-normal text-slate-500">{agentLabels[agent as keyof typeof agentLabels] ?? agent}{node.session.project_name ? ` · ${node.session.project_name}` : ""}</small></span>
                    </label>
                    {issue && <p className="mt-1 text-xs text-slate-600">{issue}</p>}
                    {picked.has(node.id) && <>
                      {dependencies.length > 0 && <p className="mt-1 text-xs text-slate-600">等待 {dependencies.map(id => planningNodes.find(item => item.id === id)?.session.title).join("、")}</p>}
                      <label className="mt-2 block text-xs font-medium text-slate-700">任务说明
                        <textarea aria-label={node.session.title + "的任务说明"} rows={2} maxLength={4000} disabled={busy} value={draft.instructions[node.id] ?? ""} onChange={event => setDraft({ ...draft, instructions: { ...draft.instructions, [node.id]: event.target.value } })} className="mt-1 block w-full rounded border border-slate-200 bg-slate-50 p-2 text-sm font-normal" />
                      </label>
                      {draft.scope !== "lead" && <CanvasExpectedDeliverableField taskTitle={node.session.title} disabled={busy}
                        value={draft.expectedDeliverables?.[node.id] ?? ""}
                        onChange={value => setDraft({ ...draft, expectedDeliverables: { ...draft.expectedDeliverables, [node.id]: value } })} />}
                      {draft.scope === "team" && <label className="mt-2 block text-xs font-medium text-slate-700">写入区域
                        <input aria-label={`${node.session.title}的协作区域`} placeholder={defaultTeamArea} maxLength={40} disabled={busy}
                          value={draft.areas?.[node.id] ?? ""} onChange={event => setDraft({ ...draft, areas: { ...draft.areas, [node.id]: event.target.value } })}
                          className="mt-1 block w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm font-normal" />
                      </label>}
                      {draft.scope === "team" && agent === "codex" && draftAreas.some(area => area !== taskArea(draft, node.id)) && (
                        <fieldset className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700">
                          <legend className="font-medium">可额外读取的区域</legend>
                          {draftAreas.filter(area => area !== taskArea(draft, node.id)).map(area => {
                            const approved = draft.readAreas?.[node.id] ?? [];
                            return <label key={area} className="inline-flex items-center gap-1">
                              <input type="checkbox" disabled={busy} checked={approved.includes(area)} onChange={event =>
                                setDraft({ ...draft, readAreas: { ...draft.readAreas, [node.id]: event.target.checked
                                  ? [...approved, area] : approved.filter(name => name !== area) } })} />
                              {area}
                            </label>;
                          })}
                        </fieldset>
                      )}
                      {proposedTasks && <select aria-label={node.session.title + "的 Agent"} value={agent} disabled={busy}
                        onChange={event => setDraft({ ...draft, agents: { ...draft.agents, [node.id]: event.target.value as NodeExecutionAgent },
                          writeRepositories: { ...draft.writeRepositories, [node.id]: undefined },
                        })} className="mt-2 mr-2 max-w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">
                        <option value="codex" disabled={checks.codex?.environment?.chat_supported === false}>Codex</option>
                        <option value="default">普通模型</option>
                        <option value="deepseek-harness" disabled={!checks["deepseek-harness"]?.environment?.chat_supported}>DeepSeek Harness</option>
                      </select>}
                      {!!repositories?.length && <select aria-label={node.session.title + "的执行范围"} value={draft.writeRepositories?.[node.id] ?? ""}
                        disabled={busy} onChange={event => setDraft({ ...draft, writeRepositories: { ...draft.writeRepositories, [node.id]: event.target.value ? Number(event.target.value) : undefined } })}
                        className="mt-2 max-w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">
                        <option value="">只读</option>
                        {repositories.map(repository => <option key={repository.id} value={repository.id}>隔离修改 · {repository.display_name || repository.name}</option>)}
                      </select>}
                      {draft.scope === "team" && picked.size > 1 && <details className="mt-2 text-xs text-slate-600">
                        <summary className="cursor-pointer">编辑依赖</summary>
                        {planningNodes.filter(source => source.id !== node.id && picked.has(source.id)).map(source => <label key={source.id} className="mt-1 flex items-center gap-2">
                          <input type="checkbox" aria-label={node.session.title + "等待" + source.session.title} checked={dependencies.includes(source.id)} disabled={busy} onChange={event => editDependency(draft, node.id, source.id, event.target.checked)} />
                          等待 {source.session.title}
                        </label>)}
                      </details>}
                    </>}
                  </div>;
                })}
              </div>
              {draft.scope === "team" && <div className="text-sm">
                <label htmlFor="canvas-parallel-limit" className="font-medium">并行任务上限</label>
                <select id="canvas-parallel-limit" aria-describedby={capacity ? "canvas-parallel-capacity" : undefined}
                  value={draft.maxParallelTasks ?? ""} disabled={busy}
                  onChange={event => setDraft({ ...draft, maxParallelTasks: Number(event.target.value) || undefined })}
                  className="ml-2 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm font-normal">
                  <option value="">默认（最多 10 项）</option>
                  {Array.from({ length: 10 }, (_, index) => index + 1).map(limit => <option key={limit} value={limit}>{limit} 项</option>)}
                </select>
                {capacity && <p id="canvas-parallel-capacity" className="mt-1 text-xs text-slate-600">账户协同槽位 {capacity.in_use}/{capacity.user_limit} · Codex {capacity.codex_limit} · DeepSeek Harness {capacity.deepseek_limit}
                  {providerChatUsage && `。普通聊天占用 ${providerChatUsage}`}</p>}
              </div>}
              {draft.scope === "team" && <div>
                <label htmlFor="canvas-collaboration-acceptance" className="text-sm font-medium">验收条件</label>
                <textarea id="canvas-collaboration-acceptance" rows={2} maxLength={4000} disabled={busy} value={draft.acceptance ?? ""} onChange={event => setDraft({ ...draft, acceptance: event.target.value })} className="mt-2 block w-full rounded border border-slate-200 bg-slate-50 p-2 text-sm" />
              </div>}
              {draft.scope === "team" && activeNodes.length > 0 && <label className="block text-sm font-medium">
                授权 Lead 代发公告
                <select value={draft.announcementLeadNodeId ?? ""} disabled={busy} onChange={event => setDraft({ ...draft, announcementLeadNodeId: event.target.value || undefined })}
                  className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal">
                  <option value="">不授权</option>
                  {activeNodes.map(node => <option key={node.id} value={node.id}>{node.session.title}</option>)}
                </select>
                <span className="mt-1 block text-xs font-normal text-slate-600">该任务完成后可发布团队公告，随后领取的任务会读取公告。</span>
              </label>}
              {draft.scope === "team" && activeNodes.length > 1 && <label className="block text-sm font-medium">
                授权 Lead 调整依赖
                <select value={draft.dependencyLeadNodeId ?? ""} disabled={busy} onChange={event => setDraft({ ...draft, dependencyLeadNodeId: event.target.value || undefined })}
                  className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal">
                  <option value="">不授权</option>
                  {activeNodes.map(node => <option key={node.id} value={node.id}>{node.session.title}</option>)}
                </select>
                <span className="mt-1 block text-xs font-normal text-slate-600">Lead 可调整尚未领取任务的开始顺序。成果通过获批区域的 Markdown 文件读取。</span>
              </label>}
              <section aria-label="批准的运行资料" className="space-y-2 border-t border-slate-100 pt-2">
                <button type="button" disabled={busy} onClick={() => openMaterials(true)} className="secondary-button"><Paperclip size={14} />引用资料</button>
                <CanvasMaterialList items={materialDraft} projects={projects} onRemove={busy ? undefined : removeMaterial} />
              </section>
            </>
          )}
          {view === "runs" && <>
            {historyError && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{historyError}</p>}
            {!run && <p className="text-sm text-slate-600">这里会显示从协同指令批准的运行及节点进展。</p>}
            {run && <>
              <select aria-label="选择协同运行" value={run.id} onChange={event => { setRunId(event.target.value); setNoteNodeId(undefined); setError(""); }} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                {runs.map(item => <option key={item.id} value={item.id}>{collaborationRunLabel(item)} · {item.goal.slice(0, 64)}</option>)}
              </select>
              <p className="whitespace-pre-wrap break-words text-sm">{run.goal}</p>
              <p className="text-xs text-slate-600">本次并行上限 {run.max_parallel_tasks ?? (run.scope === "team" ? 10 : 1)} 项 · 待领取 {run.tasks.filter(task => task.status === "pending").length} 项
                {capacity && ` · 账户协同槽位 ${capacity.in_use}/${capacity.user_limit}`}</p>
              {providerChatUsage && <p className="text-xs text-slate-600">普通聊天占用 {providerChatUsage}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700" role="status">{collaborationRunLabel(run)}</span>
                {run.status === "running" && <button type="button" disabled={busy} onClick={() => change("pause")} className="secondary-button">暂停派单</button>}
                {run.status === "paused" && <button type="button" disabled={busy} onClick={() => change("resume")} className="secondary-button">继续派单</button>}
                {["paused", "running"].includes(run.status) && <button type="button" disabled={busy} onClick={() => change("stop")} className="secondary-button text-rose-700">停止运行</button>}
                {leadReady(run) && <button type="button" disabled={busy} onClick={() => loadLeadDraft(run)} className="primary-button">载入分工草案</button>}
                {run.scope === "team" && <button type="button" disabled={busy} onClick={() => { close(); onShowRun(run.id); }} className="secondary-button">在画布查看</button>}
                {canPublishAnnouncement(run) && <button type="button" disabled={busy} onClick={() => focusAnnouncement(run)} className="secondary-button">写团队公告</button>}
                {canReviseGoal(run) && <button type="button" disabled={busy} onClick={() => focusGoalRevision(run)} className="secondary-button">修订运行目标</button>}
                {canReviseGoal(run) && <button type="button" disabled={busy} onClick={() => openMaterialRevision(run)} className="secondary-button">修订运行资料</button>}
                {run.status === "completed" && run.scope !== "lead" && <button type="button" disabled={busy} onClick={() => change("accept")} className="primary-button">确认验收</button>}
              </div>
              {run.acceptance && <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-sm"><strong className="mb-1 block">验收条件</strong>{run.acceptance}</p>}
              {run.status === "completed" && run.scope !== "lead" && <details className="text-sm text-slate-700">
                <summary className="cursor-pointer">填写验收说明（可选）</summary>
                <textarea aria-label="验收说明" rows={2} maxLength={2000} disabled={busy}
                  value={acceptanceNote?.runId === run.id ? acceptanceNote.text : ""}
                  onChange={event => setAcceptanceNote({ runId: run.id, text: event.target.value })}
                  className="mt-2 block w-full rounded border border-slate-200 bg-slate-50 p-2 text-sm" />
              </details>}
              {run.acceptance_receipt && <section aria-label="验收记录" className="space-y-1 rounded-lg border border-emerald-100 bg-emerald-50 p-3 text-sm text-emerald-950">
                <p className="font-medium">验收通过</p>
                <p className="text-xs">{run.acceptance_receipt.author} · {new Date(run.acceptance_receipt.accepted_at).toLocaleString("zh-CN")}</p>
                {run.acceptance_receipt.comment && <p className="whitespace-pre-wrap break-words">{run.acceptance_receipt.comment}</p>}
              </section>}
              <CanvasRunMaterials key={run.id} canvasId={canvasId} run={run} projects={projects} />
              {run.current_announcement && <section aria-label="当前团队公告" className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm">
                <p className="font-medium text-blue-900">当前公告 v{run.current_announcement.version}
                  <span className="ml-2 text-xs font-normal text-blue-700">{run.current_announcement.author}{run.current_announcement.source_agent && " · Lead 代发"}</span>
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-800">{run.current_announcement.text}</p>
              </section>}
              <div role="group" aria-label="运行详情" className="flex items-center gap-1 rounded-lg border border-slate-200 p-1 text-xs font-medium">
                <button type="button" aria-pressed={runView === "tasks"} onClick={() => setRunView("tasks")} className="rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-700">任务{pendingSubtasks > 0 && ` · ${pendingSubtasks} 项待审批`}</button>
                <button type="button" aria-pressed={runView === "activity"} onClick={() => { setNoteNodeId(undefined); setRunView("activity"); }} className="rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-700">运行动态</button>
              </div>
              {runView === "activity" ? <CanvasCollaborationActivity key={`${run.id}:${Boolean(run.current_announcement)}:${noteNodeId ?? ""}`}
                canvasId={canvasId} run={run} live={collaborationRunActive(run)} initialNoteNodeId={noteNodeId} /> : <>
                <CanvasSubtaskProposals canvasId={canvasId} run={run} projects={projects} onChanged={(updated, approved) => {
                  setRuns(current => mergeRuns(current, [updated]));
                  if (approved) onTaskNodesApproved(updated);
                }} onOpenTask={(nodeId, sessionId) => { close(); onOpenSession(nodeId, sessionId); }} />
                <ul className="space-y-2">
                {run.tasks.map(task => <li key={task.node_id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <button type="button" onClick={() => { close(); onOpenSession(task.node_id, task.session_id); }} className="inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline">{task.title}<ArrowUpRight size={14} /></button>
                    <span className="text-xs text-slate-600">{collaborationTaskLabel(task)} · {agentLabels[task.agent]} · 第 {task.attempt} 次{(run.goal_version ?? 1) > 1 && task.goal_version && ` · 目标 v${task.goal_version}`}{(run.materials_version ?? 1) > 1 && task.materials_version && ` · 资料 v${task.materials_version}`}{task.node_id === run.announcement_lead_node_id && " · 公告 Lead"}{task.node_id === run.dependency_lead_node_id && " · 依赖 Lead"}</span>
                    {canFollowup(run, task) && <button type="button" disabled={busy} onClick={() => focusFollowup(run, task)}
                      className="rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50">补充指令</button>}
                    <button type="button" disabled={busy} onClick={() => { setNoteNodeId(task.node_id); setRunView("activity"); }}
                      className="rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50">写协作记录</button>
                    <CanvasTaskActions key={`${run.id}:${task.node_id}:${task.attempt}`} canvasId={canvasId} run={run} task={task} disabled={busy}
                      project={projects.find(project => project.id === task.project_id)} onChange={updated => setRuns(current => mergeRuns(current, [updated]))}
                      onReassigned={updated => { setRuns(current => mergeRuns(current, [updated])); onTaskNodesApproved(updated); }} />
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-600">{task.instruction}</p>
                  <TaskWaitingFor run={run} task={task} />
                  <CanvasTaskHandoffs canvasId={canvasId} runId={run.id} task={task} onOpenSession={(nodeId, sessionId) => { close(); onOpenSession(nodeId, sessionId); }} />
                  {run.current_announcement && (task.status === "running" && (task.announcement_version ?? 0) < run.current_announcement.version
                    ? <p className="mt-1 text-xs text-amber-800">有新公告 · 本轮输入已固定</p>
                    : task.announcement_version ? <p className="mt-1 text-xs text-slate-600">本次领取使用公告 v{task.announcement_version}</p> : null)}
                  {task.write_repository_id && <p className="mt-1 text-xs text-violet-700">隔离修改</p>}
                  <CanvasTaskDeliverables canvasId={canvasId} run={run} task={task} />
                  {task.error && <p className="mt-1 text-xs text-rose-700">{task.error}</p>}
                  <CanvasFollowupList followups={(run.followups ?? []).filter(item => item.node_id === task.node_id)} />
                </li>)}
                </ul>
              </>}
            </>}
          </>}
        </div>
        {view === "plan" && draft && <footer className="sticky bottom-0 z-10 flex items-center justify-end gap-3 border-t border-slate-200 bg-white px-5 py-3">
          <span className="text-xs text-slate-500">已选 {picked.size} 项</span>
          <button type="button" disabled={!mayApprove || busy} onClick={() => void approve(draft)} className="primary-button">{busy ? "正在提交…" : draft.scope === "lead" ? "生成分工" : "批准并运行"}</button>
        </footer>}
      </dialog>
    </>
  );
}

function canPublishAnnouncement(run: CollaborationRun) {
  return run.scope === "team" && (run.status === "running" || run.status === "paused");
}

function canReviseGoal(run: CollaborationRun) {
  return run.scope !== "lead" && (run.status === "running" || run.status === "paused") && run.tasks.some(task => task.status === "pending");
}
