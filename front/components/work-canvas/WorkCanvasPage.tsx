"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Archive, ChevronUp, ExternalLink, Filter, FolderGit2, History, LayoutDashboard, LayoutTemplate, ListTodo, LoaderCircle, Lock, Map as MapIcon, Maximize, MessageSquare, Minus, MousePointer2, PanelLeftClose, PanelLeftOpen, Pencil, Pin, Play, Plus, Route, Search, Square, Trash2, WandSparkles, X } from "lucide-react";
import { KnowledgeChatHome } from "@/components/chat/KnowledgeChatHome";
import { PromptTemplateCanvasPicker } from "@/components/prompt-templates/PromptTemplateCanvasPicker";
import { useChatStreams, type ChatStreamRecord } from "@/components/chat/ChatStreamProvider";
import { CanvasCollaboration, canvasTaskDependencies, collaborationAgentLabel, collaborationRunActive, collaborationTaskExecuting, collaborationTaskLabel, type CanvasCollaborationPanel } from "@/components/work-canvas/CanvasCollaboration";
import { canFollowup } from "@/components/work-canvas/CanvasCollaborationFollowup";
import { CanvasRunParticipants, CanvasRunSummary } from "@/components/work-canvas/CanvasRunOverview";
import { CanvasProviderStatus, CanvasProviderStatusDialog } from "@/components/work-canvas/CanvasProviderStatus";
import { CanvasTaskActions } from "@/components/work-canvas/CanvasTaskActions";
import { CanvasTaskHandoffs } from "@/components/work-canvas/CanvasTaskHandoffs";
import { CanvasTaskDeliverables } from "@/components/work-canvas/CanvasTaskDeliverables";
import { CanvasTaskConversation } from "@/components/work-canvas/CanvasTaskConversation";
import { CanvasTeamAreas } from "@/components/work-canvas/CanvasTeamAreas";
import { CanvasRunMaterials } from "@/components/work-canvas/CanvasMaterialPicker";
import { useWorkCanvasViewport, type CanvasBounds, type CanvasViewport } from "@/components/work-canvas/useWorkCanvasViewport";
import type { ChatCompleteRequest } from "@/lib/chat-api";
import { createSession, deleteSession, listSessions, renameSession, type SessionSummary } from "@/lib/session-api";
import { getCodeProjects } from "@/lib/code-repository-api";
import type { CodeProject } from "@/lib/code-repository-types";
import { createProjectTaskChatSessions, listProjectTasks, type ProjectTask } from "@/lib/project-task-api";
import { getCodexModelPolicy } from "@/lib/agent-provider-api";
import { getSettings } from "@/lib/api";
import { activeProfile } from "@/lib/settings-types";
import { addWorkCanvasNode, archiveWorkCanvas, completeWorkflowRunNode, createWorkflowLink, createWorkCanvas, deleteWorkCanvasLink, getWorkCanvas, listWorkCanvases, listWorkflowRuns, prepareWorkflowExecution, registerCompletedWorkflowNode, removeWorkCanvasNode, renameWorkCanvas, saveWorkCanvasLayout, updateWorkCanvasNode } from "@/lib/work-canvas-api";
import { changeCollaboration, previewCollaborationProjectTasks } from "@/lib/work-canvas-api";
import type { CanvasDispatchCapacity, CollaborationProjectTaskDraft, CollaborationRun, CollaborationTask, NodeExecutionAgent, WorkCanvasNode, WorkCanvasSnapshot, WorkCanvasSummary, WorkflowExecution, WorkflowRun } from "@/lib/work-canvas-types";
import type { PromptTemplate } from "@/lib/prompt-template-types";

type DragState = {
  id: string;
  canvasId: string;
  pointerId: number;
  startX: number;
  startY: number;
  nodeX: number;
  nodeY: number;
};

type ConnectionPreview = { sourceId: string; x1: number; y1: number; x2: number; y2: number };
type NodeModelOption = { id: string; name: string; agent: NodeExecutionAgent };
type WorkflowStreamBinding = { canvasId: string; runId: string; nodeId: string };
type CanvasInteractionMode = "drag" | "connect";

const CANVAS_WIDTH = 2400;
const CANVAS_HEIGHT = 1400;
const NODE_WIDTH = 288;
const NODE_HEIGHT = 266;
const DEFAULT_DRAWER_WIDTH = 860;
const MIN_DRAWER_WIDTH = 480;

function clampDrawerWidth(width: number, drawer: HTMLElement) {
  const available = drawer.parentElement?.clientWidth ?? window.innerWidth;
  const maximum = getComputedStyle(drawer).position === "relative" ? Math.floor(available * 0.6) : available - 48;
  return Math.min(maximum, Math.max(MIN_DRAWER_WIDTH, width));
}

function linkPoints(source: WorkCanvasNode, target: WorkCanvasNode) {
  const width = NODE_WIDTH;
  const height = NODE_HEIGHT;
  const sourceCenter = { x: source.position_x + width / 2, y: source.position_y + height / 2 };
  const targetCenter = { x: target.position_x + width / 2, y: target.position_y + height / 2 };
  const dx = targetCenter.x - sourceCenter.x;
  const dy = targetCenter.y - sourceCenter.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0
    ? { x1: source.position_x + width, y1: sourceCenter.y, x2: target.position_x, y2: targetCenter.y }
    : { x1: source.position_x, y1: sourceCenter.y, x2: target.position_x + width, y2: targetCenter.y };
  return dy >= 0
    ? { x1: sourceCenter.x, y1: source.position_y + height, x2: targetCenter.x, y2: target.position_y }
    : { x1: sourceCenter.x, y1: source.position_y, x2: targetCenter.x, y2: target.position_y + height };
}

function nodeExecutionAgent(node: WorkCanvasNode) {
  return node.agent ?? node.session.agent?.toLowerCase();
}

function nodeModelOptions(node: WorkCanvasNode, codexModels: NodeModelOption[], llmModels: NodeModelOption[]) {
  void node;
  return [...codexModels, ...llmModels];
}

export function WorkCanvasPage() {
  return <CanvasProviderStatus><WorkCanvas /></CanvasProviderStatus>;
}

function WorkCanvas() {
  const searchParams = useSearchParams();
  const { streams, cancelStream, startStream } = useChatStreams();
  const [canvases, setCanvases] = useState<WorkCanvasSummary[]>([]);
  const [canvas, setCanvas] = useState<WorkCanvasSnapshot | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [codeProjects, setCodeProjects] = useState<CodeProject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get("node"));
  const [query, setQuery] = useState("");
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerProjectId, setPickerProjectId] = useState("all");
  const [project, setProject] = useState("all");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [leftWidth, setLeftWidth] = useState(256);
  const [rightWidth, setRightWidth] = useState(DEFAULT_DRAWER_WIDTH);
  const [leftOpen, setLeftOpen] = useState(true);
  const [mobileSessionsOpen, setMobileSessionsOpen] = useState(false);
  const [rightPinned, setRightPinned] = useState(false);
  const [sessionContextMenu, setSessionContextMenu] = useState<{ node: WorkCanvasNode; x: number; y: number } | null>(null);
  const [renamingNode, setRenamingNode] = useState<WorkCanvasNode | null>(null);
  const [sessionName, setSessionName] = useState("");
  const [sessionRenameError, setSessionRenameError] = useState("");
  const [sessionRenaming, setSessionRenaming] = useState(false);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [taskDialogMode, setTaskDialogMode] = useState<"sessions" | "collaboration" | null>(null);
  const [projectTaskDraft, setProjectTaskDraft] = useState<{ canvasId: string; draft: CollaborationProjectTaskDraft }>();
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [taskDialogError, setTaskDialogError] = useState("");
  const [taskPreview, setTaskPreview] = useState<ProjectTask | null>(null);
  const [taskProjectFilter, setTaskProjectFilter] = useState("all");
  const [taskSearch, setTaskSearch] = useState("");
  const [selectedTaskIds, setSelectedTaskIds] = useState<number[]>([]);
  const [creatingTaskSessions, setCreatingTaskSessions] = useState(false);
  const [workflowNode, setWorkflowNode] = useState<WorkCanvasNode | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [collaboration, setCollaboration] = useState<{ canvasId: string; runs: CollaborationRun[] }>();
  const [inspectedRunUpdate, setInspectedRunUpdate] = useState<{ canvasId: string; run: CollaborationRun }>();
  const [canvasRun, setCanvasRun] = useState<{ canvasId: string; runId: string | null }>();
  const [runPanel, setRunPanel] = useState<CanvasCollaborationPanel & { canvasId: string }>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [codexModelOptions, setCodexModelOptions] = useState<NodeModelOption[]>([]);
  const [llmModelOptions, setLlmModelOptions] = useState<NodeModelOption[]>([]);
  const [connectionPreview, setConnectionPreview] = useState<ConnectionPreview | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [interactionMode, setInteractionMode] = useState<CanvasInteractionMode>("drag");
  const [formatting, setFormatting] = useState(false);
  const [miniMapVisible, setMiniMapVisible] = useState(true);
  const [providerStatusOpen, setProviderStatusOpen] = useState(false);
  const [dispatchCapacity, setDispatchCapacity] = useState<CanvasDispatchCapacity | null>(null);
  const [leadInspectorId, setLeadInspectorId] = useState<string | null>(null);
  const [freeCanvasViewId, setFreeCanvasViewId] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const savingDrag = useRef(false);
  const connectionRef = useRef<ConnectionPreview | null>(null);
  const workflowStreamsRef = useRef<Record<string, WorkflowStreamBinding>>({});
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const canvasRuns = collaboration?.canvasId === canvas?.id ? collaboration?.runs : undefined;
  const requestedRun = canvasRun?.canvasId === canvas?.id ? canvasRun : undefined;
  const chosenRun = requestedRun && canvasRuns?.find(run => run.id === requestedRun.runId);
  const featuredCollaboration = chosenRun ?? canvasRuns?.find(collaborationRunActive) ?? canvasRuns?.[0];
  const previousTeam = featuredCollaboration?.scope === "lead" ? canvasRuns?.find(run => run.scope === "team") : undefined;
  const featuredLeadRun = featuredCollaboration?.source_run_id ? canvasRuns?.find(run => run.id === featuredCollaboration.source_run_id) : undefined;
  const planningRun = featuredCollaboration?.scope === "lead" ? featuredCollaboration : featuredLeadRun;
  const planningRunId = planningRun?.id ?? featuredCollaboration?.planning_lead?.run_id;
  const planningLead = planningRun?.tasks[0] ?? featuredCollaboration?.planning_lead?.task;
  const workspaceViewId = featuredCollaboration?.id ?? canvas?.id;
  const areaView = Boolean(workspaceViewId && freeCanvasViewId !== workspaceViewId);
  const teamRoots = featuredCollaboration?.scope === "team" ? (canvas?.nodes ?? []).filter(node =>
    featuredCollaboration.tasks.some(task => task.node_id === node.id && task.depends_on.length === 0)) : [];
  const leadPosition = planningLead ? {
    x: teamRoots.length ? Math.min(...teamRoots.map(node => node.position_x)) : 96,
    y: teamRoots.length ? Math.min(...teamRoots.map(node => node.position_y)) - 155 : 96,
  } : null;
  const world = (canvas?.nodes ?? []).reduce<CanvasBounds>((bounds, node) => ({
    left: Math.min(bounds.left, Math.floor(node.position_x)), top: Math.min(bounds.top, Math.floor(node.position_y)),
    right: Math.max(bounds.right, node.position_x + NODE_WIDTH + 96),
    bottom: Math.max(bounds.bottom, node.position_y + NODE_HEIGHT + 128),
  }), { left: Math.min(0, leadPosition?.x ?? 0), top: Math.min(0, (leadPosition?.y ?? 24) - 24), right: CANVAS_WIDTH, bottom: CANVAS_HEIGHT });
  const navigation = useWorkCanvasViewport(canvas?.id, world, !areaView);
  const canvasAreaRef = navigation.areaRef;
  const scaledWidth = (world.right - world.left) * navigation.zoom;
  const scaledHeight = (world.bottom - world.top) * navigation.zoom;
  const gridStep = Math.max(12, navigation.zoom * 24);
  const captureCollaborationRuns = useCallback((canvasId: string, runs: CollaborationRun[]) => setCollaboration({ canvasId, runs }), []);
  const clearRunPanel = useCallback(() => setRunPanel(undefined), []);
  const clearProjectTaskDraft = useCallback(() => setProjectTaskDraft(undefined), []);

  useEffect(() => { if (selectedId) setLeadInspectorId(null); }, [selectedId]);

  useEffect(() => {
    try {
      setLeftWidth(Number(localStorage.getItem("work-canvas:left-width")) || 256);
      setRightWidth(Number(localStorage.getItem("work-canvas:right-width")) || DEFAULT_DRAWER_WIDTH);
      setLeftOpen(localStorage.getItem("work-canvas:left-open") !== "false");
      setRightPinned(localStorage.getItem("work-canvas:right-pinned") === "true");
    } catch {
      /* storage can be unavailable in private contexts */
    }
    return () => resizeCleanupRef.current?.();
  }, []);
  useEffect(() => {
    if (!sessionContextMenu) return;
    const close = () => setSessionContextMenu(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [sessionContextMenu]);

  const persistPanelState = (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  };
  const beginResize = (side: "left" | "right", event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeCleanupRef.current?.();
    const drawer = event.currentTarget.closest<HTMLElement>("[data-canvas-right]");
    const startX = event.clientX;
    const startWidth = side === "left" ? leftWidth : drawer?.offsetWidth ?? rightWidth;
    let currentWidth = startWidth;
    const element = document.documentElement;
    const previousCursor = element.style.cursor;
    const previousUserSelect = element.style.userSelect;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      const raw = side === "left" ? startWidth + next.clientX - startX : startWidth + startX - next.clientX;
      currentWidth = drawer ? clampDrawerWidth(raw, drawer) : Math.min(480, Math.max(190, raw));
      if (side === "left") setLeftWidth(currentWidth);
      else setRightWidth(currentWidth);
    };
    const finish = (next?: PointerEvent) => {
      if (next && next.pointerId !== event.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      element.style.cursor = previousCursor;
      element.style.userSelect = previousUserSelect;
      if (currentWidth !== startWidth) persistPanelState(`work-canvas:${side}-width`, String(currentWidth));
      resizeCleanupRef.current = null;
    };
    element.style.cursor = "col-resize";
    element.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    resizeCleanupRef.current = finish;
  };

  const rightResizeHandle = <div role="separator" aria-orientation="vertical" aria-label="调整会话工作区宽度" tabIndex={0}
    title="拖动调整会话宽度" onPointerDown={event => beginResize("right", event)}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const drawer = event.currentTarget.closest<HTMLElement>("[data-canvas-right]");
      if (!drawer) return;
      event.preventDefault();
      const width = clampDrawerWidth(drawer.offsetWidth + (event.key === "ArrowLeft" ? 32 : -32), drawer);
      setRightWidth(width);
      persistPanelState("work-canvas:right-width", String(width));
    }}
    className="absolute inset-y-0 left-0 z-50 hidden w-3 -translate-x-1/2 cursor-col-resize touch-none place-items-center outline-none hover:bg-blue-100/80 focus-visible:bg-blue-100 md:grid">
    <span className="h-8 w-0.5 rounded-full bg-slate-300" aria-hidden="true" />
  </div>;

  const refreshList = async () => {
    const next = await listWorkCanvases();
    setCanvases(next);
    return next;
  };
  useEffect(() => {
    void Promise.all([refreshList(), listSessions(), getCodeProjects()])
      .then(async ([items, available, projects]) => {
        setSessions(available);
        setCodeProjects(projects);
        const requested = searchParams.get("canvas");
        const id = items.find((x) => x.id === requested)?.id ?? items[0]?.id;
        if (id) setCanvas(await getWorkCanvas(id));
      })
      .catch((value) => setError(value instanceof Error ? value.message : "加载失败"))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    void getCodexModelPolicy()
      .then((policy) => setCodexModelOptions(policy.models.filter((model) => policy.allowed_model_ids.includes(model.id)).map((model) => ({ id: model.id, name: model.name || model.id, agent: "codex" as const }))))
      .catch(() => setCodexModelOptions([]));
    void getSettings()
      .then((settings) => {
        const profile = activeProfile(settings.catalog, "llm");
        setLlmModelOptions((profile?.models ?? []).filter((model) => model.model).map((model) => ({ id: model.id, name: model.name || model.model, agent: "default" as const })));
      })
      .catch(() => setLlmModelOptions([]));
  }, []);
  useEffect(() => {
    if (!canvas) return;
    const url = new URL(window.location.href);
    url.searchParams.set("canvas", canvas.id);
    if (selectedId) url.searchParams.set("node", selectedId);
    else url.searchParams.delete("node");
    window.history.replaceState(null, "", url);
  }, [canvas?.id, selectedId]);

  const streamBySession = useMemo(
    () =>
      Object.values(streams).reduce<Record<string, ChatStreamRecord>>((map, stream) => {
        map[stream.sessionId] = stream;
        return map;
      }, {}),
    [streams],
  );
  const projects = useMemo(() => Array.from(new Map((canvas?.nodes ?? []).filter((x) => x.session.project_id).map((x) => [String(x.session.project_id), x.session.project_name || "未命名项目"]))).sort((a, b) => a[1].localeCompare(b[1])), [canvas]);
  const visibleNodes = useMemo(() => (canvas?.nodes ?? []).filter((node) => (project === "all" || String(node.session.project_id) === project) && [node.session.title, node.session.project_name, node.session.last_message].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase()))), [canvas, project, query]);
  const selected = canvas?.nodes.find((x) => x.id === selectedId) ?? null;
  const selectedLink = canvas?.edges.find((edge) => edge.id === selectedLinkId) ?? null;
  const workflowModelOptions = workflowNode ? nodeModelOptions(workflowNode, codexModelOptions, llmModelOptions) : [];
  const availableSessions = sessions.filter((session) => !canvas?.nodes.some((node) => node.session_id === session.id)).filter((session) => (pickerProjectId === "all" || String(session.project_id) === pickerProjectId) && [session.title, session.project_name, session.last_message].some((value) => value?.toLowerCase().includes(pickerQuery.trim().toLowerCase())));
  const runningCount = Object.values(streams).filter((x) => x.status === "streaming").length;
  const nodeTreeGroups = useMemo(() => {
    const nodesById = new Map(visibleNodes.map((node) => [node.id, node]));
    const inbound = new Map(visibleNodes.map((node) => [node.id, [] as string[]]));
    const outbound = new Map(visibleNodes.map((node) => [node.id, [] as string[]]));
    (areaView ? [] : canvas?.edges ?? []).forEach((edge) => {
      if (!nodesById.has(edge.source_node_id) || !nodesById.has(edge.target_node_id)) return;
      outbound.get(edge.source_node_id)?.push(edge.target_node_id);
      inbound.get(edge.target_node_id)?.push(edge.source_node_id);
    });
    const depthCache = new Map<string, number>();
    const getDepth = (id: string, path = new Set<string>()): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (path.has(id)) return 0;
      const parents = inbound.get(id) ?? [];
      const depth = parents.length === 0 ? 0 : Math.min(4, Math.max(...parents.map((parent) => getDepth(parent, new Set([...path, id])))) + 1);
      depthCache.set(id, depth);
      return depth;
    };
    const groups = new Map<string, { id: string; name: string; nodes: Array<{ node: WorkCanvasNode; depth: number; inbound: number; outbound: number }> }>();
    visibleNodes.forEach((node) => {
      const id = node.session.project_id ? String(node.session.project_id) : "unassigned";
      const group = groups.get(id) ?? { id, name: node.session.project_name || "未归属项目", nodes: [] };
      group.nodes.push({ node, depth: getDepth(node.id), inbound: (inbound.get(node.id) ?? []).length, outbound: (outbound.get(node.id) ?? []).length });
      groups.set(id, group);
    });
    return Array.from(groups.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((group) => ({ ...group, nodes: group.nodes.sort((a, b) => a.depth - b.depth || a.node.position_y - b.node.position_y || a.node.session.title.localeCompare(b.node.session.title)) }));
  }, [areaView, canvas?.edges, visibleNodes]);

  const openCanvas = async (id: string) => {
    setLoading(true);
    setError("");
    try {
      setCanvas(await getWorkCanvas(id));
      setSelectedId(null);
    } catch (value) {
      setError(value instanceof Error ? value.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };
  const openCreateDialog = () => {
    setCreateName(`工作画布 ${canvases.length + 1}`);
    setCreateError("");
    setCreateOpen(true);
  };
  const createCanvas = async () => {
    const name = createName.trim();
    if (!name) {
      setCreateError("请填写画布名称。");
      return;
    }
    setCreating(true);
    setCreateError("");
    setError("");
    try {
      const created = await createWorkCanvas(name);
      setCanvas(created);
      await refreshList();
      setCreateOpen(false);
      setCreateName("");
    } catch (value) {
      setCreateError(value instanceof Error ? value.message : "创建失败，请稍后重试。");
    } finally {
      setCreating(false);
    }
  };
  const renameCanvas = async () => {
    if (!canvas) return;
    const name = window.prompt("重命名工作画布", canvas.name)?.trim();
    if (!name || name === canvas.name) return;
    setError("");
    try {
      await renameWorkCanvas(canvas.id, name);
      setCanvas(await getWorkCanvas(canvas.id));
      await refreshList();
    } catch (value) {
      setError(value instanceof Error ? value.message : "重命名失败");
    }
  };
  const archiveCanvas = async () => {
    if (!canvas || !window.confirm(`确定归档“${canvas.name}”吗？画布中的会话不会被删除。`)) return;
    setError("");
    try {
      await archiveWorkCanvas(canvas.id);
      const next = await refreshList();
      setSelectedId(null);
      setCanvas(next[0] ? await getWorkCanvas(next[0].id) : null);
    } catch (value) {
      setError(value instanceof Error ? value.message : "归档失败");
    }
  };
  const addSession = async (session: SessionSummary) => {
    if (!canvas) return;
    const index = canvas.nodes.length;
    setError("");
    try {
      await addWorkCanvasNode(canvas.id, session.id, 80 + (index % 3) * 340, 80 + Math.floor(index / 3) * 230);
      setCanvas(await getWorkCanvas(canvas.id));
      await refreshList();
      setPickerOpen(false);
      setPickerQuery("");
    } catch (value) {
      setError(value instanceof Error ? value.message : "添加会话失败");
    }
  };
  const removeNode = async (node: WorkCanvasNode) => {
    if (!canvas) return;
    setError("");
    try {
      await removeWorkCanvasNode(canvas.id, node.id);
      setCanvas(await getWorkCanvas(canvas.id));
      await refreshList();
      setSelectedId(null);
    } catch (value) {
      setError(value instanceof Error ? value.message : "移除会话失败");
    }
  };
  const deleteNodeSession = async (node: WorkCanvasNode) => {
    if (!canvas || !window.confirm(`确定删除会话“${node.session.title}”吗？此操作会删除完整聊天记录，无法恢复。`)) return;
    setSessionContextMenu(null);
    setError("");
    try {
      const result = await deleteSession(node.session_id);
      if (!result.deleted) throw new Error("会话未删除，请稍后重试。");
      await removeWorkCanvasNode(canvas.id, node.id);
      setCanvas(await getWorkCanvas(canvas.id));
      setSessions((current) => current.filter((session) => session.id !== node.session_id));
      setSelectedId((current) => current === node.id ? null : current);
      await refreshList();
    } catch (value) {
      setError(value instanceof Error ? value.message : "删除会话失败，请稍后重试。");
    }
  };
  const openSessionRename = (node: WorkCanvasNode) => {
    setSessionContextMenu(null);
    setRenamingNode(node);
    setSessionName(node.session.title);
    setSessionRenameError("");
  };
  const saveSessionRename = async () => {
    if (!renamingNode) return;
    const name = sessionName.trim();
    if (!name) {
      setSessionRenameError("请填写会话名称。");
      return;
    }
    setSessionRenaming(true);
    setSessionRenameError("");
    try {
      const result = await renameSession(renamingNode.session_id, name);
      if (!result.ok) throw new Error("会话名称未保存，请稍后重试。");
      setCanvas((current) => current ? { ...current, nodes: current.nodes.map((node) => node.session_id === renamingNode.session_id ? { ...node, session: { ...node.session, title: name } } : node) } : current);
      setSessions((current) => current.map((session) => session.id === renamingNode.session_id ? { ...session, title: name } : session));
      setRenamingNode(null);
    } catch (value) {
      setSessionRenameError(value instanceof Error ? value.message : "重命名失败，请稍后重试。");
    } finally {
      setSessionRenaming(false);
    }
  };
  const openTaskDialog = (mode: "sessions" | "collaboration") => {
    setActionMenuOpen(false);
    setTaskDialogMode(mode);
    setTaskDialogError("");
    setTaskPreview(null);
    setTaskProjectFilter("all");
    setTaskSearch("");
    setSelectedTaskIds([]);
    setTasksLoading(true);
    void listProjectTasks()
      .then(items => setTasks(mode === "collaboration" && canvas?.scope_project_id != null
        ? items.filter(task => task.project_id === canvas.scope_project_id) : items))
      .catch((value) => setTaskDialogError(value instanceof Error ? value.message : "加载任务列表失败，请稍后重试。"))
      .finally(() => setTasksLoading(false));
  };
  const openSessionPicker = () => {
    setActionMenuOpen(false);
    setPickerQuery("");
    setPickerProjectId("all");
    setPickerOpen(true);
  };
  const openTemplatePicker = () => {
    setActionMenuOpen(false);
    setTemplatePickerOpen(true);
  };
  const useTemplateFromCanvas = (result: { template: PromptTemplate; project_id?: number | null; rendered_content: string }) => {
    const handoffId = `${result.template.id}-${Date.now()}`;
    sessionStorage.setItem("aiagent:pending-template-turn", JSON.stringify({ handoff_id: handoffId, template_id: result.template.id, template_name: result.template.name, project_id: result.project_id ?? null, content: result.rendered_content }));
    const query = new URLSearchParams({ template_handoff: handoffId });
    if (result.project_id) query.set("project", String(result.project_id));
    window.location.assign(`/chat?${query.toString()}`);
  };
  const createEmptySession = async (projectId: number) => {
    if (!canvas) throw new Error("请先选择工作画布。");
    const created = await createSession({ project_id: projectId, title: "新会话" });
    try {
      const index = canvas.nodes.length;
      await addWorkCanvasNode(canvas.id, created.id, 80 + (index % 3) * 340, 80 + Math.floor(index / 3) * 230);
      const nextCanvas = await getWorkCanvas(canvas.id);
      setCanvas(nextCanvas);
      setSelectedId(nextCanvas.nodes.find((node) => node.session_id === created.id)?.id ?? null);
      setSessions((current) => [created, ...current]);
      await refreshList();
      setPickerOpen(false);
      setPickerQuery("");
      setPickerProjectId("all");
    } catch (value) {
      try {
        await deleteSession(created.id);
      } catch {
        // Keep the original error; failed cleanup is safe to retry from the chat list.
      }
      throw value;
    }
  };
  const createTaskSessions = async () => {
    if (!canvas || selectedTaskIds.length === 0) return;
    setCreatingTaskSessions(true);
    setTaskDialogError("");
    try {
      const result = await createProjectTaskChatSessions(selectedTaskIds);
      const offset = canvas.nodes.length;
      for (const [index, item] of result.sessions.entries()) {
        await addWorkCanvasNode(canvas.id, item.session.id, 80 + ((offset + index) % 3) * 340, 80 + Math.floor((offset + index) / 3) * 230);
      }
      const nextCanvas = await getWorkCanvas(canvas.id);
      setCanvas(nextCanvas);
      setSessions(await listSessions());
      setSelectedId(nextCanvas.nodes.find((node) => result.sessions.some((item) => item.session.id === node.session_id))?.id ?? null);
      setTaskDialogMode(null);
      setSelectedTaskIds([]);
    } catch (value) {
      setTaskDialogError(value instanceof Error ? value.message : "创建会话失败，请稍后重试。");
    } finally {
      setCreatingTaskSessions(false);
    }
  };
  const createProjectTaskDraft = async () => {
    if (!canvas || selectedTaskIds.length === 0) return;
    setCreatingTaskSessions(true);
    setTaskDialogError("");
    try {
      const draft = await previewCollaborationProjectTasks(canvas.id, selectedTaskIds);
      setTaskDialogMode(null);
      setTaskPreview(null);
      setProjectTaskDraft({ canvasId: canvas.id, draft });
    } catch (value) {
      setTaskDialogError(value instanceof Error ? value.message : "生成分工草稿失败，请稍后重试。");
    } finally {
      setCreatingTaskSessions(false);
    }
  };
  const refreshCollaborationNodes = async (canvasId: string, run: CollaborationRun) => {
    try {
      const updated = await getWorkCanvas(canvasId);
      setCanvas(current => current?.id === canvasId && current.version <= updated.version ? updated : current);
      setCanvasRun({ canvasId, runId: run.id });
      setSelectedLinkId(null);
      setInteractionMode("drag");
      setSessions(current => {
        const existing = new Set(current.map(session => session.id));
        return [...updated.nodes.filter(node => !existing.has(node.session_id)).map(node => node.session), ...current];
      });
      await refreshList();
    } catch {
      setError("协同运行已更新。重新打开画布可刷新任务节点和会话。");
    }
  };
  const beginDrag = (event: React.PointerEvent, node: WorkCanvasNode) => {
    if (!canvas || interactionMode !== "drag" || !event.isPrimary || event.button !== 0 || savingDrag.current || formatting ||
      (event.target as Element).closest("button, a, input, select")) return;
    const point = navigation.point(event.clientX, event.clientY);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = {
      id: node.id,
      canvasId: canvas.id,
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      nodeX: node.position_x,
      nodeY: node.position_y,
    };
  };

  const dragPosition = (event: React.PointerEvent, drag: DragState) => {
    const point = navigation.point(event.clientX, event.clientY);
    return {
      position_x: Math.max(world.left, drag.nodeX + Math.round((point.x - drag.startX) * 100) / 100),
      position_y: Math.max(world.top, drag.nodeY + Math.round((point.y - drag.startY) * 100) / 100),
    };
  };

  const showNodePosition = (drag: DragState, position: { position_x: number; position_y: number }) => {
    setCanvas(current => current?.id === drag.canvasId ? {
      ...current,
      nodes: current.nodes.map(node => node.id === drag.id ? { ...node, ...position } : node)
    } : current);
  };
  const moveDrag = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.pointerId === event.pointerId) showNodePosition(drag, dragPosition(event, drag));
  };
  const cancelDrag = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    showNodePosition(drag, { position_x: drag.nodeX, position_y: drag.nodeY });
  };
  const endDrag = async (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (canvas?.id !== drag.canvasId) return;
    const position = dragPosition(event, drag);
    showNodePosition(drag, position);
    if (position.position_x === drag.nodeX && position.position_y === drag.nodeY) {
      if (collaborationTasks.has(drag.id)) setSelectedId(drag.id);
      return;
    }
    savingDrag.current = true;
    try {
      const result = await saveWorkCanvasLayout(canvas.id, canvas.version, [{ id: drag.id, ...position }]);
      setCanvas(current => current?.id === drag.canvasId && current.version < result.version ? { ...current, version: result.version } : current);
    } catch {
      try {
        const fresh = await getWorkCanvas(canvas.id);
        setCanvas(current => current?.id === drag.canvasId && current.version <= fresh.version ? fresh : current);
      } catch {
        showNodePosition(drag, { position_x: drag.nodeX, position_y: drag.nodeY });
        setError("保存节点位置失败，请重试。");
      }
    } finally {
      savingDrag.current = false;
    }
  };
  const startPreparedWorkflow = useCallback((prepared: WorkflowExecution) => {
    const agent = supportedAgent(prepared.agent);
    const request: ChatCompleteRequest = {
      session_id: prepared.session_id,
      message: prepared.message,
      code_project_id: prepared.project_id ?? undefined,
      agent,
      model_id: agent === "codex" ? undefined : prepared.model_id ?? undefined,
      codex_model_id: agent === "codex" ? prepared.model_id ?? undefined : undefined,
      top_k: 6,
      mode: "chat",
    };
    const streamId = startStream(request);
    workflowStreamsRef.current[streamId] = { canvasId: canvas?.id ?? "", runId: prepared.run_id, nodeId: prepared.node_id };
    return streamId;
  }, [canvas?.id, startStream]);
  const executeWorkflow = async (target: WorkCanvasNode) => {
    if (!canvas) throw new Error("请先选择工作画布。");
    const prepared = await prepareWorkflowExecution(canvas.id, target.id);
    try { startPreparedWorkflow(prepared); }
    catch (value) {
      await completeWorkflowRunNode(canvas.id, prepared.run_id, prepared.node_id, "failed", value instanceof Error ? value.message : "无法启动聊天执行。");
      throw value;
    }
  };
  useEffect(() => {
    if (!canvas) return;
    const continueRun = async (event: CustomEvent<{ sessionId?: string; streamId?: string; stopped?: boolean; commandId?: string }>, status: "completed" | "failed" | "stopped") => {
      if (event.detail?.commandId?.startsWith("canvas-collaboration-")) return;
      const streamId = event.detail?.streamId;
      const binding = streamId ? workflowStreamsRef.current[streamId] : undefined;
      const node = canvas.nodes.find((item) => item.session_id === event.detail?.sessionId);
      if (binding && binding.canvasId === canvas.id) delete workflowStreamsRef.current[streamId!];
      if (!binding && (!node || !canvas.edges.some((edge) => edge.source_node_id === node.id && edge.relation_type === "produces"))) return;
      try {
        const executions = binding
          ? await completeWorkflowRunNode(canvas.id, binding.runId, binding.nodeId, status, status === "completed" ? undefined : "聊天执行未成功完成。")
          : status === "completed" && node ? await registerCompletedWorkflowNode(canvas.id, node.id) : [];
        for (const execution of executions) {
          try { startPreparedWorkflow(execution); }
          catch (value) { await completeWorkflowRunNode(canvas.id, execution.run_id, execution.node_id, "failed", value instanceof Error ? value.message : "无法自动启动下游节点。"); }
        }
        setCanvas(await getWorkCanvas(canvas.id));
        if (historyOpen) setWorkflowRuns(await listWorkflowRuns(canvas.id));
      } catch (value) {
        setError(value instanceof Error ? value.message : "更新流程运行状态失败");
      }
    };
    const complete = (event: Event) => void continueRun(event as CustomEvent<{ sessionId?: string; streamId?: string; stopped?: boolean }>, "completed");
    const failed = (event: Event) => {
      const streamEvent = event as CustomEvent<{ sessionId?: string; streamId?: string; stopped?: boolean }>;
      void continueRun(streamEvent, streamEvent.detail?.stopped ? "stopped" : "failed");
    };
    window.addEventListener("aiagent:chat-stream-complete", complete);
    window.addEventListener("aiagent:chat-stream-failed", failed);
    return () => {
      window.removeEventListener("aiagent:chat-stream-complete", complete);
      window.removeEventListener("aiagent:chat-stream-failed", failed);
    };
  }, [canvas, historyOpen, startPreparedWorkflow]);
  const completeWorkflowLink = async (sourceId: string, targetId: string) => {
    if (!canvas || sourceId === targetId) return;
    setError("");
    try {
      await createWorkflowLink(canvas.id, sourceId, targetId);
      setCanvas(await getWorkCanvas(canvas.id));
    } catch (value) {
      setError(value instanceof Error ? value.message : "建立流程关系失败");
    }
  };
  const fitCanvas = () => {
    if (!visibleNodes.length && !leadPosition) return;
    const rendered = new Map(Array.from(canvasAreaRef.current?.querySelectorAll<HTMLElement>("[data-canvas-node-id]") ?? [],
      element => [element.dataset.canvasNodeId, element]));
    navigation.fit(visibleNodes.reduce<CanvasBounds>((bounds, node) => {
      const element = rendered.get(node.id);
      return {
        left: Math.min(bounds.left, node.position_x), top: Math.min(bounds.top, node.position_y),
        right: Math.max(bounds.right, node.position_x + (element?.offsetWidth ?? NODE_WIDTH)),
        bottom: Math.max(bounds.bottom, node.position_y + (element?.offsetHeight ?? NODE_HEIGHT)),
      };
    }, leadPosition ? { left: leadPosition.x, top: leadPosition.y, right: leadPosition.x + NODE_WIDTH, bottom: leadPosition.y + 105 }
      : { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }));
  };
  const formatCanvasNodes = async () => {
    if (!canvas || formatting || savingDrag.current || dragRef.current) return;
    setFormatting(true);
    setError("");
    try {
      const nodesById = new Map(canvas.nodes.map((node) => [node.id, node]));
      const parents = new Map(canvas.nodes.map((node) => [node.id, [] as string[]]));
      displayEdges.forEach((edge) => {
        if (nodesById.has(edge.source_node_id) && nodesById.has(edge.target_node_id)) parents.get(edge.target_node_id)?.push(edge.source_node_id);
      });
      const levelCache = new Map<string, number>();
      const levelOf = (id: string, path = new Set<string>()): number => {
        if (levelCache.has(id)) return levelCache.get(id)!;
        if (path.has(id)) return 0;
        const sourceIds = parents.get(id) ?? [];
        const level = sourceIds.length === 0 ? 0 : Math.max(...sourceIds.map((sourceId) => levelOf(sourceId, new Set([...path, id])))) + 1;
        levelCache.set(id, level);
        return level;
      };
      const layers = new Map<number, WorkCanvasNode[]>();
      canvas.nodes.forEach((node) => {
        const level = Math.min(5, levelOf(node.id));
        const layer = layers.get(level) ?? [];
        layer.push(node);
        layers.set(level, layer);
      });
      const layout = Array.from(layers.entries()).flatMap(([level, nodes]) =>
        nodes.sort((a, b) => (a.session.project_name || "").localeCompare(b.session.project_name || "") || a.session.title.localeCompare(b.session.title)).map((node, index) => ({
          id: node.id,
          position_x: 88 + level * 360,
          position_y: 108 + index * 318,
        })),
      );
      const result = await saveWorkCanvasLayout(canvas.id, canvas.version, layout);
      const positionById = new Map(layout.map((item) => [item.id, item]));
      setCanvas(current => current?.id === canvas.id && current.version < result.version
        ? { ...current, version: result.version, nodes: current.nodes.map(node => ({ ...node, ...(positionById.get(node.id) ?? {}) })) }
        : current);
    } catch (value) {
      setError(value instanceof Error ? value.message : "整理节点失败");
      const fresh = await getWorkCanvas(canvas.id).catch(() => null);
      if (fresh) setCanvas(current => current?.id === canvas.id && current.version <= fresh.version ? fresh : current);
    } finally {
      setFormatting(false);
    }
  };
  const startConnection = (event: React.PointerEvent<HTMLButtonElement>, node: WorkCanvasNode) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    const point = navigation.point(event.clientX, event.clientY);
    event.currentTarget.setPointerCapture(event.pointerId);
    const connection = { sourceId: node.id, x1: point.x, y1: point.y, x2: point.x, y2: point.y };
    connectionRef.current = connection;
    setConnectionPreview(connection);
  };
  const moveConnection = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!connectionRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const point = navigation.point(event.clientX, event.clientY);
    connectionRef.current = { ...connectionRef.current, x2: point.x, y2: point.y };
    setConnectionPreview(connectionRef.current);
  };
  const endConnection = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-canvas-node-id]");
    const targetId = target?.dataset.canvasNodeId;
    const sourceId = connectionRef.current?.sourceId;
    connectionRef.current = null;
    setConnectionPreview(null);
    if (sourceId && targetId && sourceId !== targetId) void completeWorkflowLink(sourceId, targetId);
  };
  const removeSelectedLink = async () => {
    if (!canvas || !selectedLinkId) return;
    setError("");
    try {
      await deleteWorkCanvasLink(canvas.id, selectedLinkId);
      setCanvas(await getWorkCanvas(canvas.id));
      setSelectedLinkId(null);
    } catch (value) {
      setError(value instanceof Error ? value.message : "删除连线失败");
    }
  };
  const saveNodeModel = async (node: WorkCanvasNode, modelId: string) => {
    if (!canvas || node.model_id === modelId) return;
    setError("");
    try {
      await updateWorkCanvasNode(canvas.id, node.id, { role: node.role ?? "", skills: node.skills ?? [], agent: "codex", model_id: modelId || null });
      setCanvas(await getWorkCanvas(canvas.id));
    } catch (value) {
      setError(value instanceof Error ? value.message : "保存节点模型失败");
    }
  };
  const openWorkflowHistory = async () => {
    if (!canvas) return;
    setHistoryOpen(true);
    setHistoryLoading(true);
    try { setWorkflowRuns(await listWorkflowRuns(canvas.id)); }
    catch (value) { setError(value instanceof Error ? value.message : "加载流程历史失败"); }
    finally { setHistoryLoading(false); }
  };
  const featuredProject = codeProjects.find(project => project.id === featuredCollaboration?.tasks[0]?.project_id);
  const showDefaultDependencies = featuredCollaboration?.scope === "team" &&
    (collaborationRunActive(featuredCollaboration) || featuredCollaboration.created_task_nodes || featuredCollaboration.has_dependency_adjustments) &&
    featuredCollaboration.tasks.some(task => canvas?.nodes.some(node => node.id === task.node_id));
  const displayedRun = requestedRun ? chosenRun : showDefaultDependencies ? featuredCollaboration : undefined;
  const activeCollaborationSessions = new Set(canvasRuns?.flatMap(run => run.tasks.filter(task => task.status === "running").map(task => task.session_id)));
  const collaborationTasks = new Map(featuredCollaboration?.tasks.map(task => [task.node_id, task]));
  const selectedTask = selected && collaborationTasks.get(selected.id);
  const inspectedTask = selectedTask && selectedTask.session_id === selected?.session_id ? selectedTask : undefined;
  const dockSession = rightPinned && !inspectedTask;
  const displayEdges = displayedRun?.tasks.flatMap(task => task.depends_on.map(source => ({
    id: `${source}:${task.node_id}`, source_node_id: source, target_node_id: task.node_id,
    relation_type: "produces" as const, pending_count: 0,
  }))) ?? canvas?.edges ?? [];

  function openCollaborationSession(nodeId: string, sessionId: string) {
    setMobileSessionsOpen(false);
    if (planningLead?.node_id === nodeId && planningLead.session_id === sessionId && planningRunId) {
      setSelectedId(null);
      setLeadInspectorId(planningRunId);
    } else if (canvas?.nodes.some(node => node.id === nodeId && node.session_id === sessionId)) setSelectedId(nodeId);
    else window.location.assign(`/chat?session=${encodeURIComponent(sessionId)}`);
  }

  function addressCollaborationTask(run: CollaborationRun, task: CollaborationTask) {
    if (!canvas) return;
    setMobileSessionsOpen(false);
    if (!dockSession || window.matchMedia("(max-width: 1279px)").matches) setSelectedId(null);
    setRunPanel({ canvasId: canvas.id, runId: run.id, tab: "followup", nodeId: task.node_id, attempt: task.attempt });
  }

  async function stopObservedTask(canvasId: string, run: CollaborationRun, task: CollaborationTask) {
    const updated = await changeCollaboration(canvasId, run, "stop_task", task);
    setInspectedRunUpdate({ canvasId, run: updated });
  }

  return (
    <div className="flex h-dvh min-h-0 overflow-hidden bg-slate-100">
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-2 sm:gap-3 sm:px-4 max-lg:h-[72px] max-lg:pl-[72px]">
          <LayoutDashboard size={18} className="hidden shrink-0 text-blue-600 sm:block" />
          <select aria-label="选择工作画布" value={canvas?.id ?? ""} onChange={(e) => void openCanvas(e.target.value)} className="min-w-0 max-w-32 rounded-lg border border-slate-200 px-2 py-2 text-sm font-semibold sm:max-w-56 sm:px-3">
            <option value="" disabled>
              选择工作画布
            </option>
            {canvases.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.node_count}
              </option>
            ))}
          </select>
          <button className="secondary-button" onClick={openCreateDialog}>
            <Plus size={14} />
            <span className="sr-only sm:not-sr-only">新建画布</span>
          </button>
          <button className="icon-button" title="重命名画布" disabled={!canvas} onClick={() => void renameCanvas()}>
            <Pencil size={15} />
          </button>
          <button className="icon-button text-slate-500" title="归档画布" disabled={!canvas} onClick={() => void archiveCanvas()}>
            <Archive size={15} />
          </button>
          <button className="secondary-button" disabled={!canvas} onClick={() => void openWorkflowHistory()}>
            <History size={14} />
            <span className="sr-only sm:not-sr-only">运行历史</span>
          </button>
          <div className="ml-auto hidden shrink-0 items-center gap-2 text-xs text-slate-500 md:flex">
            <Activity size={14} />
            {dispatchCapacity && <span>账户协同槽位 <b className="text-slate-900">{dispatchCapacity.in_use} / {dispatchCapacity.user_limit}</b></span>}
            {runningCount > 0 && <span>浏览器会话 <b className="text-slate-900">{runningCount}</b></span>}
            {activeCollaborationSessions.size > 0 && <span>本画布协同 <b className="text-slate-900">{activeCollaborationSessions.size}</b> 项进行中</span>}
          </div>
        </header>
        <div className="relative flex min-h-0 flex-1">
          {(leftOpen || mobileSessionsOpen) ? (
            <>
              <aside data-canvas-left className={`shrink-0 border-r border-slate-200 bg-white p-3 md:relative ${leftOpen ? "md:block" : "md:hidden"}
                ${mobileSessionsOpen ? "max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:shadow-lg" : "max-md:hidden"}`}
                style={{ width: leftWidth, maxWidth: "calc(100% - 2rem)" }}>
                <button
                  type="button"
                  onClick={() => {
                    if (window.matchMedia("(min-width: 768px)").matches) {
                      setLeftOpen(false);
                      persistPanelState("work-canvas:left-open", "false");
                    } else setMobileSessionsOpen(false);
                  }}
                  className="absolute right-2 top-2 z-10 grid h-7 w-7 place-items-center rounded-md bg-white text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  title="收起会话栏"
                >
                  <PanelLeftClose size={15} />
                </button>
                <div className="relative pr-8">
                  <Search size={14} className="absolute left-3 top-3 text-slate-400" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索会话、项目、内容" className="h-9 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-xs" />
                </div>
                <div className="relative mt-2">
                  <Filter size={14} className="absolute left-3 top-3 text-slate-400" />
                  <select value={project} onChange={(e) => setProject(e.target.value)} className="h-9 w-full rounded-lg border border-slate-200 pl-9 pr-2 text-xs">
                    <option value="all">全部项目</option>
                    {projects.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="workspace-scroll mt-3 max-h-[calc(100dvh-165px)] space-y-3 overflow-y-auto pr-1">
                  {!areaView && featuredCollaboration && <CanvasRunParticipants run={featuredCollaboration} sourceRun={featuredLeadRun}
                    project={featuredProject?.display_name || featuredProject?.name} onOpenSession={openCollaborationSession} onAddress={addressCollaborationTask}
                    onCheckProviders={() => setProviderStatusOpen(true)} />}
                  <p className="px-1 text-[10px] font-semibold tracking-widest text-slate-400">{areaView ? "项目会话" : "项目层级 · 会话关系"}</p>
                  {nodeTreeGroups.map((group) => (
                    <section key={group.id} className="overflow-hidden rounded-xl border border-slate-100 bg-slate-50/70">
                      <div className="flex items-center gap-2 border-b border-slate-100 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700">
                        <FolderGit2 size={13} className="text-blue-600" />
                        <span className="min-w-0 flex-1 truncate">{group.name}</span>
                        <span className="text-[10px] font-medium text-slate-400">{group.nodes.length}</span>
                      </div>
                      <div className="p-1">
                        {group.nodes.map(({ node, depth, inbound, outbound }) => (
                          <button key={node.id} onClick={() => { setSelectedId(node.id); setMobileSessionsOpen(false); }} onContextMenu={(event) => { event.preventDefault(); setSelectedId(node.id); setSessionContextMenu({ node, x: event.clientX, y: event.clientY }); }} className={`flex w-full items-center gap-1.5 rounded-lg py-2 pr-2 text-left text-xs transition ${selectedId === node.id ? "bg-blue-50 text-blue-700" : "hover:bg-white hover:text-slate-900"}`} style={{ paddingLeft: `${8 + Math.min(depth, 4) * 13}px` }} title={areaView ? node.session.title : `上游 ${inbound} · 下游 ${outbound}`}>
                            <span className="w-3 shrink-0 text-center text-slate-300">{depth > 0 ? "↳" : "•"}</span>
                            <StatusDot stream={streamBySession[node.session_id]} />
                            <span className="min-w-0 flex-1 truncate">{node.session.title}</span>
                            {(inbound > 0 || outbound > 0) && <span className="shrink-0 text-[10px] text-slate-400">{inbound > 0 ? `←${inbound}` : ""}{inbound > 0 && outbound > 0 ? " " : ""}{outbound > 0 ? `→${outbound}` : ""}</span>}
                          </button>
                        ))}
                      </div>
                    </section>
                  ))}
                  {nodeTreeGroups.length === 0 && <p className="px-2 py-6 text-center text-xs text-slate-400">没有匹配的会话节点</p>}
                </div>
              </aside>
              {leftOpen && <div role="separator" aria-label="调整会话栏宽度" onPointerDown={(event) => beginResize("left", event)} className="z-30 -mx-0.5 hidden w-1 cursor-col-resize bg-transparent transition hover:bg-blue-400 md:block" />}
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setLeftOpen(true);
                persistPanelState("work-canvas:left-open", "true");
              }}
              className="m-2 hidden h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-500 shadow-sm hover:text-blue-600 md:grid"
              title="展开会话栏"
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {canvas && featuredCollaboration && <CanvasRunSummary run={featuredCollaboration}
            onOpen={() => setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "tasks" })} />}
          {canvas && <div role="toolbar" aria-label="画布工具" className="z-30 flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-200 bg-white px-2 py-1">
            <button type="button" onClick={() => setMobileSessionsOpen(true)} aria-label="打开会话栏" className="icon-button h-8 w-8 md:hidden"><PanelLeftOpen size={15} /></button>
            {workspaceViewId && <button type="button"
              onClick={() => { setActionMenuOpen(false); setFreeCanvasViewId(areaView ? workspaceViewId : null); }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-100 px-2 text-xs font-medium text-slate-700 hover:bg-blue-100 hover:text-blue-800">
              <LayoutDashboard size={14} />{areaView ? "自由画布" : "团队工作区"}
            </button>}
            {!areaView && <>
            {displayedRun && <button type="button" onClick={() => setCanvasRun({ canvasId: canvas.id, runId: null })} title="切回画布连线" className="inline-flex h-8 items-center gap-1 rounded-lg bg-violet-50 px-2 text-xs font-medium text-violet-700"><X size={13} />本次分工</button>}
            <button type="button" onClick={() => setInteractionMode("drag")} aria-pressed={interactionMode === "drag"} className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${interactionMode === "drag" ? "bg-blue-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}><MousePointer2 size={14} />拖拽模式</button>
            <button type="button" onClick={() => { setCanvasRun({ canvasId: canvas.id, runId: null }); setInteractionMode("connect"); }} aria-pressed={interactionMode === "connect"} className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${interactionMode === "connect" ? "bg-blue-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}><Route size={14} />连线模式</button>
            <button type="button" onClick={() => void formatCanvasNodes()} disabled={formatting} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:cursor-wait disabled:opacity-50"><WandSparkles size={14} className="text-violet-600" />{formatting ? "整理中…" : "整理排版"}</button>
            <button type="button" onClick={() => setMiniMapVisible((value) => !value)} aria-pressed={miniMapVisible} className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${miniMapVisible ? "bg-slate-100 text-slate-700" : "text-slate-500 hover:bg-slate-100"}`}><MapIcon size={14} />小地图</button>
            </>}
            {areaView && <button type="button" onClick={() => openTaskDialog("collaboration")}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-slate-700 hover:bg-slate-100"><Plus size={14} />从任务创建草稿</button>}
            {areaView && previousTeam && <button type="button" onClick={() => setCanvasRun({ canvasId: canvas.id, runId: previousTeam.id })}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-slate-700 hover:bg-slate-100"><History size={14} />查看上次协作区域</button>}
            <button type="button" onClick={() => setProviderStatusOpen(true)} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100"><Activity size={14} />Agent 环境</button>
            {featuredCollaboration && <>
              <button type="button" onClick={() => setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "tasks" })}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"><ListTodo size={14} />协同任务</button>
              <button type="button" onClick={() => setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "activity" })}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"><Activity size={14} />运行动态</button>
            </>}
          </div>}
          {areaView && canvas && featuredCollaboration && <CanvasTeamAreas key={featuredCollaboration.id} canvasId={canvas.id}
            run={featuredCollaboration} previousTeam={previousTeam} lead={planningLead} selectedNode={selectedId}
            onLead={() => {
              if (planningRunId) { setSelectedId(null); setLeadInspectorId(planningRunId); }
              else setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "tasks" });
            }}
            onReviewLead={() => setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "tasks" })}
            onTask={(task, run) => {
              if (run.id !== featuredCollaboration.id) setCanvasRun({ canvasId: canvas.id, runId: run.id });
              openCollaborationSession(task.node_id, task.session_id);
            }} onChange={run => setInspectedRunUpdate({ canvasId: canvas.id, run })} />}
          {areaView && !featuredCollaboration && <section aria-label="团队工作区" className="grid min-h-0 flex-1 place-items-center bg-slate-50 p-5 text-center">
            <div>
              <h2 className="text-base font-semibold text-slate-900">团队工作区</h2>
              <p className="mt-2 text-sm text-slate-600">在下方输入目标，交给 Lead 分工。</p>
            </div>
          </section>}
          {!areaView && <section
            ref={canvasAreaRef}
            aria-label="工作画布视野"
            tabIndex={canvas ? 0 : undefined}
            className={`workspace-scroll relative min-w-0 flex-1 overflow-auto overscroll-contain bg-slate-50 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400 ${canvas ? navigation.panning ? "touch-none cursor-grabbing select-none" : "touch-none cursor-grab" : ""}`}
            style={canvas ? {
              backgroundImage: "radial-gradient(#cbd5e1 1px, transparent 1px)", backgroundSize: `${gridStep}px ${gridStep}px`,
              backgroundPosition: `${-navigation.viewport.left * navigation.zoom}px ${-navigation.viewport.top * navigation.zoom}px`,
            } : undefined}
            onScroll={navigation.syncViewport}
            onPointerDown={navigation.startPan}
            onPointerMove={navigation.movePan}
            onPointerUp={navigation.finishPan}
            onPointerCancel={navigation.finishPan}
            onLostPointerCapture={navigation.finishPan}
            onKeyDown={navigation.handleKeyboard}
          >
            {loading && (
              <div className="absolute inset-0 z-20 grid place-items-center bg-white/70">
                <LoaderCircle className="animate-spin text-blue-600" />
              </div>
            )}
            {error && <div className="m-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
            {!loading && !canvas && <Empty onCreate={openCreateDialog} />}{" "}
            {canvas && (
              <div className="relative min-h-full min-w-full overflow-hidden" style={{ width: scaledWidth, height: scaledHeight }}>
              <div data-canvas-world className="absolute origin-top-left" style={{
                width: world.right - world.left, height: world.bottom - world.top, transform: `scale(${navigation.zoom})`,
                left: `max(0px, calc((100% - ${scaledWidth}px) / 2))`, top: `max(0px, calc((100% - ${scaledHeight}px) / 2))`,
              }}>
                <svg viewBox={`${world.left} ${world.top} ${world.right - world.left} ${world.bottom - world.top}`}
                  className="absolute inset-0 h-full w-full" aria-label={displayedRun ? "本次分工的任务依赖" : "会话工作流关系"}>
                  <defs><marker id="delivery-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8" fill="none" stroke="#64748b" /></marker></defs>
                  {leadPosition && teamRoots.map(node => <path key={`lead:${node.id}`} d={`M${leadPosition.x + 144} ${leadPosition.y + 105} V${leadPosition.y + 127} H${node.position_x + 144} V${node.position_y}`}
                    fill="none" stroke="#4f46e5" strokeWidth="2" strokeDasharray="5 5" markerEnd="url(#delivery-arrow)" pointerEvents="none" />)}
                  {displayEdges.map((edge) => {
                    const source = canvas.nodes.find((node) => node.id === edge.source_node_id);
                    const target = canvas.nodes.find((node) => node.id === edge.target_node_id);
                    if (!source || !target) return null;
                    const { x1, y1, x2, y2 } = linkPoints(source, target);
                    if (displayedRun) return <g key={edge.id} aria-label={`${source.session.title}到${target.session.title}`}>
                      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#7c3aed" strokeWidth="2" markerEnd="url(#delivery-arrow)" pointerEvents="none" />
                    </g>;
                    const active = selectedLinkId === edge.id;
                    return <g key={edge.id} data-canvas-edge><line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth="14" className="cursor-pointer" onClick={(event) => { event.stopPropagation(); setSelectedLinkId(edge.id); }} /><line x1={x1} y1={y1} x2={x2} y2={y2} stroke={active ? "#dc2626" : edge.relation_type === "produces" ? "#2563eb" : "#64748b"} strokeWidth={active ? "2.5" : "1.5"} strokeDasharray="6 7" markerEnd="url(#delivery-arrow)" pointerEvents="none" /><text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8} textAnchor="middle" className="pointer-events-none fill-slate-500 text-[11px]">{edge.relation_type === "produces" ? "上游输入" : edge.label || "关联"}</text></g>;
                  })}
                  {connectionPreview && <line x1={connectionPreview.x1} y1={connectionPreview.y1} x2={connectionPreview.x2} y2={connectionPreview.y2} stroke="#2563eb" strokeWidth="2" strokeDasharray="5 5" markerEnd="url(#delivery-arrow)" pointerEvents="none" />}
                </svg>
                {selectedLink && (() => { const source = canvas.nodes.find((node) => node.id === selectedLink.source_node_id); const target = canvas.nodes.find((node) => node.id === selectedLink.target_node_id); if (!source || !target) return null; const { x1, y1, x2, y2 } = linkPoints(source, target); return <button type="button" onClick={() => void removeSelectedLink()} className="absolute z-20 inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-600 shadow-sm hover:bg-rose-50" style={{ left: (x1 + x2) / 2 - world.left, top: (y1 + y2) / 2 - world.top + 6, transform: "translateX(-50%)" }}><Trash2 size={12} />删除连线</button>; })()}
                {planningLead && planningRunId && leadPosition && <button type="button" data-canvas-lead onPointerDown={event => event.stopPropagation()}
                  onClick={() => { setSelectedId(null); setLeadInspectorId(planningRunId); }}
                  className="absolute z-10 h-[105px] w-72 rounded-2xl border border-indigo-300 bg-indigo-50 px-4 py-3 text-left shadow-sm hover:border-indigo-500"
                  style={{ left: leadPosition.x - world.left, top: leadPosition.y - world.top }}>
                  <span className="flex items-center justify-between gap-2 text-xs font-semibold text-indigo-800"><span>Lead · 分工协调</span><span>{collaborationTaskLabel(planningLead)}</span></span>
                  <span className="mt-1 block truncate font-semibold text-slate-900">{planningLead.title}</span>
                  <span className="mt-1 block truncate text-xs text-slate-600">{collaborationAgentLabel(planningLead.agent)} · {featuredCollaboration?.scope === "team" ? `已分派 ${featuredCollaboration.tasks.length} 项任务` : "生成分工草案"}</span>
                </button>}
                {visibleNodes.map((node) => {
                  const stream = streamBySession[node.session_id];
                  const nodeSkills = node.skills ?? [];
                  const collaborationTask = collaborationTasks.get(node.id);
                  const hasNewAnnouncement = collaborationTask?.status === "running" &&
                    (featuredCollaboration?.current_announcement?.version ?? 0) > (collaborationTask.announcement_version ?? 0);
                  const availableNodeModels = nodeModelOptions(node, codexModelOptions, llmModelOptions);
                  const presetModel = node.agent === "deepseek-harness" ? "DeepSeek Harness（服务端配置）"
                    : node.model_id ? availableNodeModels.find((model) => model.id === node.model_id)?.name ?? node.model_id : null;
                  return (
                  <article
                    key={node.id}
                    data-canvas-node-id={node.id}
                    onPointerDown={(e) => beginDrag(e, node)}
                    onPointerMove={moveDrag}
                    onPointerUp={event => void endDrag(event)}
                    onPointerCancel={cancelDrag}
                    onLostPointerCapture={event => {
                      cancelDrag(event);
                      if (connectionRef.current) { connectionRef.current = null; setConnectionPreview(null); }
                    }}
                    onDoubleClick={() => setSelectedId(node.id)}
                    style={{
                      transform: `translate(${node.position_x - world.left}px, ${node.position_y - world.top}px)`,
                    }}
                    className={`absolute left-0 top-0 w-72 select-none rounded-2xl border bg-white p-4 shadow-sm transition-shadow ${interactionMode === "drag" ? "cursor-grab active:cursor-grabbing" : "cursor-default"} ${selectedId === node.id ? "border-blue-400 shadow-lg shadow-blue-100" : "border-slate-200 hover:shadow-md"}`}
                  >
                    <div className="flex items-center gap-2">
                      {collaborationTask ? <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${collaborationTaskExecuting(collaborationTask) ? "animate-pulse bg-blue-500 motion-reduce:animate-none" : collaborationTask.status === "completed" ? "bg-emerald-500" : "bg-slate-400"}`} /> : <StatusDot stream={stream} />}
                      <span className="text-[10px] font-semibold tracking-wider text-slate-600">{collaborationTask ? `${collaborationAgentLabel(collaborationTask.agent)} · ${collaborationTaskLabel(collaborationTask)}` : statusLabel(stream)}</span>
                      {stream?.status === "streaming" && <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); cancelStream(stream.id); }} className="ml-1 inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-100" title="结束运行"><Square size={9} fill="currentColor" />结束</button>}
                      <span className={`ml-auto rounded-full px-2 py-0.5 text-[10px] ${node.session.priority === "high" ? "bg-rose-50 text-rose-600" : "bg-slate-100 text-slate-500"}`}>{node.session.priority === "high" ? "高优先级" : "普通"}</span>
                    </div>
                    {interactionMode === "connect" && <><button type="button" onPointerDown={(event) => startConnection(event, node)} onPointerMove={moveConnection} onPointerUp={endConnection} className="absolute -left-2 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border-2 border-blue-500 bg-white shadow-sm transition hover:scale-125" title="从左侧拖出连线" aria-label="从左侧拖出连线" /><button type="button" onPointerDown={(event) => startConnection(event, node)} onPointerMove={moveConnection} onPointerUp={endConnection} className="absolute -right-2 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border-2 border-blue-500 bg-white shadow-sm transition hover:scale-125" title="从右侧拖出连线" aria-label="从右侧拖出连线" /><button type="button" onPointerDown={(event) => startConnection(event, node)} onPointerMove={moveConnection} onPointerUp={endConnection} className="absolute left-1/2 -top-2 h-4 w-4 -translate-x-1/2 rounded-full border-2 border-blue-500 bg-white shadow-sm transition hover:scale-125" title="从上侧拖出连线" aria-label="从上侧拖出连线" /><button type="button" onPointerDown={(event) => startConnection(event, node)} onPointerMove={moveConnection} onPointerUp={endConnection} className="absolute bottom-[-0.5rem] left-1/2 h-4 w-4 -translate-x-1/2 rounded-full border-2 border-blue-500 bg-white shadow-sm transition hover:scale-125" title="从下侧拖出连线" aria-label="从下侧拖出连线" /></>}
                    <div className="mt-3 flex items-start gap-2"><h2 className="min-w-0 flex-1 line-clamp-2 text-sm font-semibold text-slate-900">{node.session.title}</h2><div className="flex shrink-0 gap-1"><button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setWorkflowNode(node); }} className="icon-button h-6 w-6" title="配置节点模型、职责与 Skill"><Pencil size={13} /></button><button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); void executeWorkflow(node).catch((value) => setError(value instanceof Error ? value.message : "无法启动节点")); }} className="icon-button h-6 w-6 text-blue-600" title="执行此节点"><Play size={13} fill="currentColor" /></button></div></div>
                    <p className="mt-2 flex items-center gap-1 truncate text-xs text-slate-500">
                      <FolderGit2 size={12} />
                      {node.session.project_name || "未归属项目"}
                    </p>
                    <p className="mt-2 flex items-center gap-1 truncate text-[11px] text-violet-600" title={modelLabel(node.session, stream)}>
                      <Activity size={12} />
                      {modelLabel(node.session, stream)}
                    </p>
                    <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setWorkflowNode(node); }} className="mt-1 block max-w-full truncate text-left text-[11px] text-fuchsia-700 hover:text-fuchsia-900 hover:underline" title="点击选择节点执行模型">预设模型：{presetModel || "沿用会话（点击选择）"}</button>
                    <p className="mt-2 truncate text-[11px] text-blue-700" title={node.role || undefined}>职责：{node.role || "未设置"}</p>
                    <p className="mt-1 truncate text-[11px] text-violet-700" title={nodeSkills.join("、") || undefined}>Skill：{nodeSkills.length > 0 ? nodeSkills.join("、") : "未设置"}</p>
                    {collaborationTask && <button type="button" data-collaboration-node={node.id} onClick={() => setSelectedId(node.id)}
                      title="查看协同任务详情" className="mt-1 block max-w-full truncate text-left text-[11px] font-medium text-blue-700 hover:underline">
                      协同 · {collaborationTaskLabel(collaborationTask)}{hasNewAnnouncement && <span className="ml-2 text-amber-800">有新公告</span>}
                      {!!collaborationTask.handoffs?.length && <span className="ml-2 text-slate-600">收到 {collaborationTask.handoffs.length} 项交接</span>}
                      {(collaborationTask.deliverables?.length || collaborationTask.write_artifact) && <span className="ml-2 text-slate-600">
                        产出 {(collaborationTask.deliverables?.length ?? 0) + Number(Boolean(collaborationTask.write_artifact))} 项
                      </span>}
                    </button>}
                    <p title={collaborationTask?.instruction} className="mt-3 line-clamp-2 min-h-10 text-xs leading-5 text-slate-600">{collaborationTask?.instruction || node.session.last_message || "暂无会话内容"}</p>
                    <div className="mt-3 border-t border-slate-100 pt-3 text-[10px] text-slate-400">
                      {node.session.message_count} 条消息 · {new Date(node.session.updated_at).toLocaleString()}
                    </div>
                  </article>
                  );
                })}
              </div>
              </div>
            )}
          </section>}
          {!areaView && !loading && canvas?.nodes.length === 0 && !planningLead && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-4 pt-12">
            <div className="pointer-events-auto rounded-xl border border-slate-200 bg-white px-5 py-4 text-center shadow-sm">
              <p className="mb-3 max-w-xs text-sm text-slate-600">在下方输入目标，让 Lead 拟定分工。批准后在这里查看任务节点和依赖。</p>
              <button type="button" className="primary-button" onClick={() => openTaskDialog("collaboration")}><ListTodo size={16} />从任务创建草稿</button>
            </div>
          </div>}
          {canvas && !areaView && <div role="group" aria-label="画布缩放" className="absolute bottom-3 left-3 z-30 flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 text-slate-700 shadow-sm">
            <button type="button" className="icon-button h-7 w-7" onClick={() => navigation.zoomBy(1 / 1.2)} aria-label="缩小画布" title="缩小画布"><Minus size={15} /></button>
            <span className="min-w-9 text-center text-xs tabular-nums" aria-label="当前画布缩放">{Math.round(navigation.zoom * 100)}%</span>
            <button type="button" className="icon-button h-7 w-7" onClick={() => navigation.zoomBy(1.2)} aria-label="放大画布" title="放大画布"><Plus size={15} /></button>
            <button type="button" className="icon-button h-7 w-7" onClick={fitCanvas} disabled={!visibleNodes.length && !leadPosition} aria-label="适应画布" title="适应画布"><Maximize size={15} /></button>
          </div>}
          {canvas && !areaView && miniMapVisible && <CanvasMiniMap world={world} nodes={visibleNodes} edges={displayEdges} viewport={navigation.viewport} onNavigate={navigation.centerOn} />}
          </div>
          {canvas && <CanvasCollaboration key={canvas.id} canvas={canvas} projects={codeProjects} sessions={sessions} selectedId={selectedId} onAddSession={openSessionPicker} onRunsChange={captureCollaborationRuns}
            onCapacityChange={setDispatchCapacity}
            openPanel={runPanel?.canvasId === canvas.id ? runPanel : undefined} onPanelOpened={clearRunPanel}
            projectTaskDraft={projectTaskDraft?.canvasId === canvas.id ? projectTaskDraft.draft : undefined} onProjectTaskDraftOpened={clearProjectTaskDraft}
            onTaskNodesApproved={run => void refreshCollaborationNodes(canvas.id, run)}
            updatedRun={inspectedRunUpdate?.canvasId === canvas.id ? inspectedRunUpdate.run : undefined}
            onShowRun={runId => {
              setSelectedLinkId(null);
              setInteractionMode("drag");
              setFreeCanvasViewId(null);
              setCanvasRun({ canvasId: canvas.id, runId });
            }}
            onOpenSession={openCollaborationSession} />}
          </div>
          {selected && (
            <>
              <aside
                data-canvas-right
                className={`absolute inset-y-0 right-0 z-40 flex min-w-0 max-w-full shrink-0 flex-col border-l border-slate-200 bg-white shadow-[-8px_0_24px_rgba(15,23,42,0.10)] sm:max-w-[calc(100%_-_3rem)] ${dockSession ? "xl:relative xl:z-auto xl:max-w-[60%]" : ""}`}
                style={{
                  width: rightWidth,
                }}
              >
                {rightResizeHandle}
                {(() => {
                  const selectedStream = streamBySession[selected.session_id];
                  return <div className="flex h-11 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3">
                  <MessageSquare size={15} className="text-blue-600" />
                  <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{selected.session.title}</h2>
                  <span className="hidden max-w-44 truncate text-[11px] text-violet-600 sm:inline" title={selected.model_id ? "节点预设模型" : "节点尚未预设模型"}>{selected.model_id ? `节点预设 · ${nodeModelOptions(selected, codexModelOptions, llmModelOptions).find((model) => model.id === selected.model_id)?.name ?? selected.model_id}` : "节点模型未预设"}</span>
                  {!inspectedTask && selectedStream?.status === "streaming" && <button type="button" onClick={() => cancelStream(selectedStream.id)} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 text-[11px] font-medium text-rose-600 hover:bg-rose-100" title="结束当前会话运行"><Square size={11} fill="currentColor" />结束运行</button>}
                  {!inspectedTask && <button
                    type="button"
                    onClick={() => {
                      const next = !rightPinned;
                      setRightPinned(next);
                      persistPanelState("work-canvas:right-pinned", String(next));
                    }}
                    className={`icon-button ${rightPinned ? "text-blue-600" : "text-slate-400"}`}
                    title={rightPinned ? "已锁定到画布，点击改为浮动抽屉" : "锁定到画布"}
                  >
                    {rightPinned ? <Lock size={15} /> : <Pin size={15} />}
                  </button>}
                  <button onClick={() => setSelectedId(null)} className="icon-button" title="关闭会话工作区">
                    <X size={16} />
                  </button>
                  <button onClick={() => void removeNode(selected)} className="icon-button text-rose-500" title="从画布移除">
                    <Trash2 size={15} />
                  </button>
                </div>;
                })()}
                <div className="min-h-0 flex-1 overflow-hidden">
                  {canvas && featuredCollaboration && inspectedTask ? <CanvasTaskConversation key={`${featuredCollaboration.id}:${inspectedTask.node_id}:${inspectedTask.attempt}`}
                    details={<CanvasTaskInspector canvasId={canvas.id} run={featuredCollaboration} task={inspectedTask}
                      projects={codeProjects} onOpenSession={openCollaborationSession}
                      onChange={run => setInspectedRunUpdate({ canvasId: canvas.id, run })}
                      onReassigned={run => { setInspectedRunUpdate({ canvasId: canvas.id, run }); void refreshCollaborationNodes(canvas.id, run); }}
                      onAddress={() => addressCollaborationTask(featuredCollaboration, inspectedTask)}
                      onOpenNote={() => setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "activity", noteNodeId: inspectedTask.node_id })}
                      onOpenRun={() => setRunPanel({ canvasId: canvas.id, runId: featuredCollaboration.id, tab: "tasks" })} />}>
                    <KnowledgeChatHome embedded embeddedSessionId={inspectedTask.session_id}
                      observedCanvasDelivery={taskDelivery(inspectedTask, () => stopObservedTask(canvas.id, featuredCollaboration, inspectedTask))}
                      embeddedCodexModelId={nodeExecutionAgent(selected) === "codex" ? selected.model_id : undefined} onEmbeddedCodexModelChange={(modelId) => void saveNodeModel(selected, modelId)} />
                  </CanvasTaskConversation> : <KnowledgeChatHome embedded embeddedSessionId={selected.session_id} embeddedCodexModelId={nodeExecutionAgent(selected) === "codex" ? selected.model_id : undefined} onEmbeddedCodexModelChange={(modelId) => void saveNodeModel(selected, modelId)} />}
                </div>
              </aside>
            </>
          )}
          {!selected && canvas && planningRunId && planningLead && leadInspectorId === planningRunId && <aside data-canvas-right aria-label="Lead 执行窗口"
            className="absolute inset-y-0 right-0 z-40 flex max-w-full flex-col border-l border-indigo-200 bg-white shadow-lg sm:max-w-[calc(100%_-_3rem)]"
            style={{ width: rightWidth }}>
            {rightResizeHandle}
            <header className="flex shrink-0 items-center gap-2 border-b border-indigo-100 bg-indigo-50 px-3 py-2 text-sm">
              <span className="font-semibold text-indigo-800">Lead</span><span className="min-w-0 flex-1 truncate">{planningLead.title}</span>
              <button type="button" aria-label="关闭 Lead 执行窗口" onClick={() => setLeadInspectorId(null)} className="icon-button"><X size={16} /></button>
            </header>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2 text-xs text-slate-700">
              <span role="status">{collaborationTaskLabel(planningLead)} · 第 {planningLead.attempt} 次</span>
              {planningRun && <CanvasTaskActions canvasId={canvas.id} run={planningRun} task={planningLead}
                onChange={run => setInspectedRunUpdate({ canvasId: canvas.id, run })} onReassigned={() => {}} />}
              {planningLead.error && <p role="alert" className="basis-full break-words text-rose-700">{planningLead.error}</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-hidden"><KnowledgeChatHome key={planningLead.session_id} embedded
              embeddedSessionId={planningLead.session_id}
              observedCanvasDelivery={taskDelivery(planningLead, planningRun ? () => stopObservedTask(canvas.id, planningRun, planningLead) : undefined)} /></div>
          </aside>}
        </div>
      </main>
      <CanvasProviderStatusDialog open={providerStatusOpen} onClose={() => setProviderStatusOpen(false)} />
      {pickerOpen && (
        <SessionPicker
          sessions={availableSessions}
          projects={codeProjects}
          projectId={pickerProjectId}
          query={pickerQuery}
          onProjectChange={setPickerProjectId}
          onQuery={setPickerQuery}
          onClose={() => {
            setPickerOpen(false);
            setPickerQuery("");
            setPickerProjectId("all");
          }}
          onAdd={addSession}
          onCreate={createEmptySession}
        />
      )}{" "}
      {createOpen && (
        <CreateCanvasDialog
          name={createName}
          error={createError}
          busy={creating}
          onChange={(value) => {
            setCreateName(value);
            setCreateError("");
          }}
          onClose={() => {
            if (!creating) setCreateOpen(false);
          }}
          onSubmit={() => void createCanvas()}
        />
      )}
      {historyOpen && canvas && <WorkflowHistoryDialog runs={workflowRuns} loading={historyLoading} onClose={() => setHistoryOpen(false)} onRefresh={() => void openWorkflowHistory()} onOpenSession={(sessionId) => {
        const node = canvas.nodes.find((item) => item.session_id === sessionId);
        if (node) { setSelectedId(node.id); setHistoryOpen(false); return; }
        window.location.assign(`/chat?session=${encodeURIComponent(sessionId)}`);
      }} />}
      {sessionContextMenu && <SessionContextMenu node={sessionContextMenu.node} x={sessionContextMenu.x} y={sessionContextMenu.y} onRename={openSessionRename} onDelete={(node) => void deleteNodeSession(node)} />}
      {renamingNode && <RenameSessionDialog name={sessionName} error={sessionRenameError} busy={sessionRenaming} onChange={(value) => { setSessionName(value); setSessionRenameError(""); }} onClose={() => { if (!sessionRenaming) setRenamingNode(null); }} onSubmit={() => void saveSessionRename()} />}
      {workflowNode && canvas && <NodeWorkflowDialog node={workflowNode} modelOptions={workflowModelOptions} onClose={() => setWorkflowNode(null)} onSave={async (payload) => { await updateWorkCanvasNode(canvas.id, workflowNode.id, payload); setCanvas(await getWorkCanvas(canvas.id)); setWorkflowNode(null); }} />}
      {canvas && !areaView && <FloatingActions anchorRef={canvasAreaRef} layoutKey={selectedId ?? ""} open={actionMenuOpen} onOpenChange={setActionMenuOpen} onAddExisting={openSessionPicker} onChooseTemplate={openTemplatePicker} onCreateFromTasks={() => openTaskDialog("sessions")} onCreateTaskDraft={() => openTaskDialog("collaboration")} />}
      {templatePickerOpen && <PromptTemplateCanvasPicker onClose={() => setTemplatePickerOpen(false)} onUsed={useTemplateFromCanvas} />}
      {taskDialogMode && <TaskSessionDialog mode={taskDialogMode} tasks={tasks} loading={tasksLoading} error={taskDialogError} projectFilter={taskProjectFilter} search={taskSearch} selectedTaskIds={selectedTaskIds} busy={creatingTaskSessions} onProjectFilter={setTaskProjectFilter} onSearch={setTaskSearch} onSelectionChange={setSelectedTaskIds} onPreview={setTaskPreview} onClose={() => { if (!creatingTaskSessions) { setTaskDialogMode(null); setTaskPreview(null); } }} onSubmit={() => void (taskDialogMode === "collaboration" ? createProjectTaskDraft() : createTaskSessions())} />}
      {taskPreview && <TaskDetailDialog task={taskPreview} onClose={() => setTaskPreview(null)} />}
    </div>
  );
}

function CanvasMiniMap({ world, nodes, edges, viewport, onNavigate }: { world: CanvasBounds; nodes: WorkCanvasNode[]; edges: WorkCanvasSnapshot["edges"]; viewport: CanvasViewport; onNavigate: (x: number, y: number) => void }) {
  const width = world.right - world.left;
  const height = world.bottom - world.top;
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const moveViewport = (event: React.MouseEvent<HTMLButtonElement>) => {
    const graphic = event.currentTarget.querySelector("svg");
    const matrix = graphic?.getScreenCTM()?.inverse();
    if (!matrix || event.detail === 0) {
      onNavigate(world.left + width / 2, world.top + height / 2);
      return;
    }
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    onNavigate(point.x, point.y);
  };
  return (
    <div className="absolute bottom-16 right-3 z-30 w-36 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-lg border border-slate-200 bg-white p-2 shadow-sm sm:w-52">
      <div className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[10px] font-semibold tracking-wide text-slate-500"><MapIcon size={12} />画布小地图</div>
      <button type="button" onClick={moveViewport} className="block w-full overflow-hidden rounded-lg bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-400" aria-label="点击跳转画布位置">
        <svg viewBox={`${world.left} ${world.top} ${width} ${height}`} className="block h-24 w-full sm:h-28">
          <rect x={world.left} y={world.top} width={width} height={height} fill="#f8fafc" />
          {edges.map((edge) => {
            const source = nodesById.get(edge.source_node_id);
            const target = nodesById.get(edge.target_node_id);
            if (!source || !target) return null;
            const { x1, y1, x2, y2 } = linkPoints(source, target);
            return <line key={edge.id} x1={x1} y1={y1} x2={x2} y2={y2} stroke={edge.relation_type === "produces" ? "#60a5fa" : "#94a3b8"} strokeWidth="10" strokeDasharray="20 20" />;
          })}
          {nodes.map((node) => <rect key={node.id} x={node.position_x} y={node.position_y} width={NODE_WIDTH} height={NODE_HEIGHT} rx="34" fill={node.role ? "#dbeafe" : "#e2e8f0"} stroke="#60a5fa" strokeWidth="8" />)}
          <rect data-minimap-viewport x={Math.max(world.left, viewport.left)} y={Math.max(world.top, viewport.top)}
            width={Math.max(0, Math.min(world.right, viewport.left + viewport.width) - Math.max(world.left, viewport.left))}
            height={Math.max(0, Math.min(world.bottom, viewport.top + viewport.height) - Math.max(world.top, viewport.top))}
            fill="rgba(37,99,235,0.08)" stroke="#2563eb" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
      </button>
    </div>
  );
}

function WorkflowHistoryDialog({ runs, loading, onClose, onRefresh, onOpenSession }: { runs: WorkflowRun[]; loading: boolean; onClose: () => void; onRefresh: () => void; onOpenSession: (sessionId: string) => void }) {
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? runs[0] ?? null;
  const titleByNodeId = new Map<string, string>(selectedRun?.steps.map((step): [string, string] => [step.node_id, step.session_title]) ?? []);
  return <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/35 p-4" role="presentation" onMouseDown={onClose}>
    <section className="flex max-h-[min(760px,calc(100dvh-32px))] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="workflow-history-title" onMouseDown={(event) => event.stopPropagation()}>
      <div className="flex items-start gap-3 border-b border-slate-100 p-5"><span className="grid h-10 w-10 place-items-center rounded-xl bg-violet-50 text-violet-600"><History size={19} /></span><div className="min-w-0 flex-1"><h2 id="workflow-history-title" className="text-base font-semibold text-slate-900">流程运行历史</h2><p className="mt-1 text-xs leading-5 text-slate-500">每次画布触发都会记录节点链路、上游输入、执行模型与结果；失败会停止后续自动触发。</p></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={16} /></button></div>
      <div className="grid min-h-0 flex-1 md:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="workspace-scroll border-b border-slate-100 p-3 md:border-b-0 md:border-r md:border-slate-100">
          <button type="button" onClick={onRefresh} disabled={loading} className="secondary-button mb-2 w-full justify-center">{loading ? "刷新中…" : "刷新历史"}</button>
          {runs.length === 0 && <p className="px-2 py-4 text-xs leading-5 text-slate-400">暂无画布流程运行记录。</p>}
          <div className="space-y-1">{runs.map((run) => <button type="button" key={run.id} onClick={() => setSelectedRunId(run.id)} className={`w-full rounded-lg px-3 py-2.5 text-left text-xs ${selectedRun?.id === run.id ? "bg-violet-50 text-violet-800" : "hover:bg-slate-50 text-slate-600"}`}><div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${workflowStatusColor(run.status)}`} /><span className="font-medium">{workflowStatusLabel(run.status)}</span><span className="ml-auto text-[10px] text-slate-400">{run.steps.length} 步</span></div><p className="mt-1 truncate text-[11px] text-slate-400">{formatWorkflowTime(run.started_at)}</p></button>)}</div>
        </aside>
        <div className="workspace-scroll min-h-0 overflow-y-auto p-5">
          {!selectedRun ? <div className="grid h-full min-h-48 place-items-center text-sm text-slate-400">选择一条运行记录查看链路。</div> : <><div className="flex flex-wrap items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${workflowStatusColor(selectedRun.status)}`} /><span className="text-sm font-semibold text-slate-800">{workflowStatusLabel(selectedRun.status)}</span><span className="text-xs text-slate-400">开始于 {formatWorkflowTime(selectedRun.started_at)}</span>{selectedRun.finished_at && <span className="text-xs text-slate-400">结束于 {formatWorkflowTime(selectedRun.finished_at)}</span>}</div><div className="mt-5 space-y-0">{selectedRun.steps.map((step, index) => <div key={`${step.node_id}:${step.started_at ?? index}`} className="relative flex gap-3 pb-5 last:pb-0"><div className="flex w-5 shrink-0 flex-col items-center"><span className={`mt-1 h-3 w-3 rounded-full ring-4 ring-white ${workflowStatusColor(step.status)}`} />{index < selectedRun.steps.length - 1 && <span className="mt-1 w-px flex-1 bg-violet-200" />}</div><article className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50/70 p-3"><div className="flex flex-wrap items-center gap-x-2 gap-y-1"><h3 className="text-sm font-semibold text-slate-800">{step.session_title}</h3><span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-slate-500">{workflowStatusLabel(step.status)}</span>{step.model_id && <span className="text-[11px] text-violet-700">{step.model_id}</span>}{step.session_id && <button type="button" onClick={() => onOpenSession(step.session_id!)} className="ml-auto inline-flex items-center gap-1 text-[11px] text-blue-600 hover:underline"><ExternalLink size={12} />查看日志</button>}</div>{step.source_node_ids.length > 0 && <p className="mt-2 text-xs text-slate-500">上游输入：{step.source_node_ids.map((nodeId) => titleByNodeId.get(nodeId) || nodeId.slice(0, 8)).join("、")}</p>}<p className="mt-2 text-[11px] text-slate-400">{formatWorkflowTime(step.started_at)}{step.finished_at ? ` → ${formatWorkflowTime(step.finished_at)}` : " · 执行中"}</p>{step.error && <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-2 text-xs text-rose-700">{step.error}</p>}</article></div>)}</div></>}
        </div>
      </div>
    </section>
  </div>;
}

function NodeWorkflowDialog({ node, modelOptions, onClose, onSave }: { node: WorkCanvasNode; modelOptions: NodeModelOption[]; onClose: () => void; onSave: (payload: { role: string; skills: string[]; agent: NodeExecutionAgent | null; model_id: string | null }) => Promise<void> }) {
  const [role, setRole] = useState(node.role ?? "");
  const [skills, setSkills] = useState(node.skills ?? []);
  const [skillInput, setSkillInput] = useState("");
  const [modelId, setModelId] = useState(node.model_id ?? "");
  const [agent, setAgent] = useState<NodeExecutionAgent | null>(node.agent ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const codexOptions = modelOptions.filter((model) => model.agent === "codex");
  const cloudOptions = modelOptions.filter((model) => model.agent === "default");
  const savedModelIsUnavailable = Boolean(modelId && !modelOptions.some((model) => model.id === modelId));
  const addSkill = () => {
    const next = skillInput.trim().replace(/[,，]+$/u, "");
    if (!next) return;
    if (skills.length >= 12) return setError("最多可添加 12 个 Skill。");
    if (skills.some((item) => item.toLocaleLowerCase() === next.toLocaleLowerCase())) return setSkillInput("");
    setSkills((items) => [...items, next]);
    setSkillInput("");
    setError("");
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const selectedModel = modelOptions.find((model) => model.id === modelId);
      await onSave({ role, skills, agent: agent ?? selectedModel?.agent ?? null, model_id: agent === "deepseek-harness" ? null : modelId || null });
    }
    catch (value) { setError(value instanceof Error ? value.message : "保存失败，请稍后重试。"); }
    finally { setBusy(false); }
  };
  return <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/30 p-4" role="presentation" onMouseDown={onClose}>
    <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="node-workflow-title" onMouseDown={(event) => event.stopPropagation()}>
      <div className="flex items-start gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-50 text-blue-600"><Pencil size={18} /></span><div className="min-w-0 flex-1"><h2 id="node-workflow-title" className="text-base font-semibold text-slate-900">配置节点编排</h2><p className="mt-1 truncate text-xs text-slate-500">{node.session.title}</p></div><button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label="关闭"><X size={16} /></button></div>
      <label className="mt-5 block text-sm font-medium text-slate-700">执行 Agent
        <select value={agent ?? ""} onChange={event => {
          const next = (event.target.value || null) as NodeExecutionAgent | null;
          setAgent(next);
          if (next === "deepseek-harness" || (next && modelOptions.find(model => model.id === modelId)?.agent !== next)) setModelId("");
        }} className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm">
          <option value="">沿用会话 Agent</option>
          <option value="codex">Codex</option>
          <option value="deepseek-harness">DeepSeek Harness</option>
          <option value="default">普通模型</option>
        </select>
      </label>
      {agent === "deepseek-harness" ? <p className="mt-2 text-xs text-slate-600">模型由服务端 DeepSeek Harness 配置选择。</p> : <label className="mt-4 block text-sm font-medium text-slate-700">
        执行模型（节点预设）
        <select value={modelId} onChange={(event) => {
          setModelId(event.target.value);
          const option = modelOptions.find(model => model.id === event.target.value);
          if (option) setAgent(option.agent);
        }} className="mt-2 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-50">
          <option value="">沿用会话最近模型</option>
          {savedModelIsUnavailable && <option value={modelId}>已保存：{modelId}</option>}
          {(!agent || agent === "codex") && codexOptions.length > 0 && <optgroup label="Codex 本地">{codexOptions.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</optgroup>}
          {(!agent || agent === "default") && cloudOptions.length > 0 && <optgroup label="云端模型">{cloudOptions.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</optgroup>}
        </select>
        <span className="mt-1.5 block text-xs font-normal leading-5 text-slate-500">选择 Codex 模型会同时把该节点设为 Codex 执行；执行时优先采用这里设置的模型。</span>
      </label>}
      <label className="mt-5 block text-sm font-medium text-slate-700">职责<textarea value={role} onChange={(event) => setRole(event.target.value)} maxLength={2000} rows={3} placeholder="例如：把上游结论整理为可验收的开发任务" className="mt-2 w-full resize-y rounded-xl border border-slate-200 px-3 py-2.5 text-sm leading-6 outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-50" /></label>
      <label className="mt-4 block text-sm font-medium text-slate-700">Skill（可多选、手工填写）<div className="mt-2 rounded-xl border border-slate-200 bg-white p-2 focus-within:border-blue-500 focus-within:ring-4 focus-within:ring-blue-50"><div className="flex flex-wrap gap-1.5">{skills.map((skill) => <span key={skill} className="inline-flex items-center gap-1 rounded-lg bg-violet-50 px-2 py-1 text-xs text-violet-700">{skill}<button type="button" onClick={() => setSkills((items) => items.filter((item) => item !== skill))} aria-label={`移除 Skill：${skill}`} className="text-violet-400 hover:text-rose-600"><X size={12} /></button></span>)}<input value={skillInput} onChange={(event) => setSkillInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addSkill(); } }} maxLength={160} placeholder={skills.length ? "继续输入后按 Enter" : "例如：front-creator，按 Enter 添加"} className="h-7 min-w-40 flex-1 border-0 px-1 text-sm outline-none" /></div></div></label>
      <p className="mt-2 text-xs leading-5 text-slate-500">Skill 填写后按 Enter 或逗号添加；按住节点四周的蓝色连接点并拖到另一节点即可连线。</p>
      {error && <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
      <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4"><button type="button" className="secondary-button" onClick={onClose} disabled={busy}>取消</button><button type="button" className="primary-button" onClick={() => void save()} disabled={busy}>{busy ? "保存中…" : "保存配置"}</button></div>
    </section>
  </div>;
}

function SessionContextMenu({ node, x, y, onRename, onDelete }: { node: WorkCanvasNode; x: number; y: number; onRename: (node: WorkCanvasNode) => void; onDelete: (node: WorkCanvasNode) => void }) {
  const pointerActionRef = useRef(false);
  const beginRename = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    pointerActionRef.current = true;
    onRename(node);
  };
  const beginDelete = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    pointerActionRef.current = true;
    onDelete(node);
  };
  const clickRename = () => {
    if (pointerActionRef.current) return;
    onRename(node);
  };
  const clickDelete = () => {
    if (pointerActionRef.current) return;
    onDelete(node);
  };
  return (
    <div role="menu" aria-label={`${node.session.title} 的操作`} onPointerDown={(event) => event.stopPropagation()} className="fixed z-[60] min-w-40 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl" style={{ left: Math.min(x, window.innerWidth - 184), top: Math.min(y, window.innerHeight - 112) }}>
      <button type="button" role="menuitem" onPointerDown={beginRename} onClick={clickRename} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700 focus:bg-blue-50 focus:outline-none">
        <Pencil size={14} />
        重命名会话
      </button>
      <div className="my-1 border-t border-slate-100" />
      <button type="button" role="menuitem" onPointerDown={beginDelete} onClick={clickDelete} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-rose-600 hover:bg-rose-50 focus:bg-rose-50 focus:outline-none">
        <Trash2 size={14} />
        删除会话
      </button>
    </div>
  );
}

function RenameSessionDialog({ name, error, busy, onChange, onClose, onSubmit }: { name: string; error: string; busy: boolean; onChange: (value: string) => void; onClose: () => void; onSubmit: () => void }) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]" role="presentation" onMouseDown={onClose}>
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.28)]" role="dialog" aria-modal="true" aria-labelledby="rename-session-title" onMouseDown={(event) => event.stopPropagation()}>
        <form onSubmit={(event) => { event.preventDefault(); onSubmit(); }} className="p-5">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-50 text-blue-600"><Pencil size={19} /></span>
            <div className="min-w-0 flex-1">
              <h2 id="rename-session-title" className="text-base font-semibold text-slate-900">重命名会话</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500">仅更新会话名称，不影响已有消息或双击打开会话。</p>
            </div>
          </div>
          <label htmlFor="work-canvas-session-name" className="mt-5 block text-sm font-medium text-slate-800">会话名称</label>
          <input id="work-canvas-session-name" autoFocus value={name} maxLength={160} onChange={(event) => onChange(event.target.value)} className={`mt-2 h-11 w-full rounded-xl border px-3.5 text-sm outline-none focus:ring-4 ${error ? "border-rose-300 focus:border-rose-400 focus:ring-rose-50" : "border-slate-200 focus:border-blue-500 focus:ring-blue-50"}`} aria-describedby="work-canvas-session-name-error" />
          {error && <p id="work-canvas-session-name-error" role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" disabled={busy} onClick={onClose} className="h-10 rounded-lg px-4 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40">取消</button>
            <button type="submit" disabled={busy || !name.trim()} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus:outline-none focus:ring-4 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-300">{busy && <LoaderCircle size={16} className="animate-spin" />}保存</button>
          </div>
        </form>
      </section>
    </div>
  );
}

function FloatingActions({ anchorRef, layoutKey, open, onOpenChange, onAddExisting, onChooseTemplate, onCreateFromTasks, onCreateTaskDraft }: { anchorRef: { current: HTMLElement | null }; layoutKey: string; open: boolean; onOpenChange: (value: boolean) => void; onAddExisting: () => void; onChooseTemplate: () => void; onCreateFromTasks: () => void; onCreateTaskDraft: () => void }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState({ right: 20, bottom: 20 });
  useEffect(() => {
    const updatePosition = () => {
      const bounds = anchorRef.current?.getBoundingClientRect();
      if (!bounds) return;
      setPosition({ right: Math.max(16, window.innerWidth - bounds.right + 20), bottom: Math.max(16, window.innerHeight - bounds.bottom + 20) });
    };
    updatePosition();
    const observer = typeof ResizeObserver === "undefined" || !anchorRef.current ? null : new ResizeObserver(updatePosition);
    if (observer && anchorRef.current) observer.observe(anchorRef.current);
    window.addEventListener("resize", updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updatePosition);
    };
  }, [anchorRef, layoutKey]);
  useEffect(() => {
    if (!open) return;
    const closeWhenOutside = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onOpenChange(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("pointerdown", closeWhenOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeWhenOutside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [onOpenChange, open]);
  return (
    <div ref={rootRef} style={position} className="fixed z-40 flex flex-col items-end gap-3">
      <button type="button" onClick={() => onOpenChange(!open)} aria-expanded={open} aria-haspopup="menu" aria-controls="work-canvas-floating-actions" className="order-2 grid h-14 w-14 place-items-center rounded-full bg-blue-600 text-white shadow-[0_10px_24px_rgba(37,99,235,0.36)] transition hover:bg-blue-700 focus:outline-none focus:ring-4 focus:ring-blue-200 active:scale-95" aria-label={open ? "收起画布快捷操作" : "展开画布快捷操作"}>
        {open ? <ChevronUp size={24} /> : <Plus size={25} />}
      </button>
      {open && (
        <div id="work-canvas-floating-actions" role="menu" aria-label="画布快捷操作" className="order-1 w-[min(18rem,calc(100vw-2.5rem))] rounded-2xl border border-slate-200 bg-white p-2 shadow-[0_16px_48px_rgba(15,23,42,0.18)]">
          <button type="button" role="menuitem" onClick={onAddExisting} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-200">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-600"><MessageSquare size={18} /></span>
            <span><b className="block font-semibold">添加已有会话</b><span className="mt-0.5 block text-xs text-slate-500">按坤伴项目筛选后，快速加入画布</span></span>
          </button>
          <button type="button" role="menuitem" onClick={onChooseTemplate} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-200">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-violet-50 text-violet-600"><LayoutTemplate size={18} /></span>
            <span><b className="block font-semibold">从模板创建会话</b><span className="mt-0.5 block text-xs text-slate-500">选择模板并填写变量后，预填到新的聊天草稿</span></span>
          </button>
          <button type="button" role="menuitem" onClick={onCreateTaskDraft} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-200">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-blue-50 text-blue-600"><ListTodo size={18} /></span>
            <span><b className="block font-semibold">从任务创建草稿</b><span className="mt-0.5 block text-xs text-slate-500">核对分工和依赖后批准运行</span></span>
          </button>
          <button type="button" role="menuitem" onClick={onCreateFromTasks} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-200">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-blue-50 text-blue-600"><ListTodo size={18} /></span>
            <span><b className="block font-semibold">从任务创建会话</b><span className="mt-0.5 block text-xs text-slate-500">批量选择已关联项目的任务，先写入草稿</span></span>
          </button>
        </div>
      )}
    </div>
  );
}

function TaskDetailDialog({ task, onClose }: { task: ProjectTask; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-end bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:justify-center sm:p-4" role="presentation" onMouseDown={onClose}>
      <section className="flex max-h-[min(42rem,100dvh)] w-full flex-col rounded-t-3xl bg-white shadow-[0_24px_80px_rgba(15,23,42,0.32)] sm:max-w-2xl sm:rounded-2xl" role="dialog" aria-modal="true" aria-labelledby="task-detail-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-600"><ListTodo size={20} /></span>
          <div className="min-w-0 flex-1"><h2 id="task-detail-title" className="line-clamp-2 text-base font-semibold text-slate-900">{task.title}</h2><p className="mt-1 text-xs text-slate-500">{task.project_name || "未命名项目"}{task.work_item_id ? ` · 工作项 #${task.work_item_id}` : ""}{task.status ? ` · ${task.status}` : ""}</p></div>
          <button type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="关闭详情"><X size={17} /></button>
        </div>
        <div className="workspace-scroll min-h-0 overflow-y-auto p-4 sm:p-5">
          <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{task.description || "该任务没有填写详情。"}</p>
          {task.external_url && <a href={task.external_url} target="_blank" rel="noreferrer" className="mt-5 inline-flex text-sm font-medium text-blue-600 hover:text-blue-700 hover:underline">打开原始工作项</a>}
        </div>
        <div className="border-t border-slate-100 p-4 text-right sm:px-5"><button type="button" onClick={onClose} className="h-10 rounded-lg px-4 text-sm font-medium text-slate-600 hover:bg-slate-100">关闭</button></div>
      </section>
    </div>
  );
}

function TaskSessionDialog({ mode, tasks, loading, error, projectFilter, search, selectedTaskIds, busy, onProjectFilter, onSearch, onSelectionChange, onPreview, onClose, onSubmit }: { mode: "sessions" | "collaboration"; tasks: ProjectTask[]; loading: boolean; error: string; projectFilter: string; search: string; selectedTaskIds: number[]; busy: boolean; onProjectFilter: (value: string) => void; onSearch: (value: string) => void; onSelectionChange: (ids: number[]) => void; onPreview: (task: ProjectTask) => void; onClose: () => void; onSubmit: () => void }) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onClose]);
  const projects = Array.from(new Map(tasks.filter((task) => task.project_id).map((task) => [String(task.project_id), task.project_name || "未命名项目"]))).sort((left, right) => left[1].localeCompare(right[1]));
  const normalizedSearch = search.trim().toLowerCase();
  const visibleTasks = tasks.filter((task) => (projectFilter === "all" || String(task.project_id) === projectFilter) && [task.title, task.description, task.work_item_id, task.assignee, task.status].some((value) => value?.toLowerCase().includes(normalizedSearch)));
  const selected = new Set(selectedTaskIds);
  const isCollaboration = mode === "collaboration";
  const selectedProjectId = tasks.find(task => selected.has(task.id))?.project_id;
  const unavailable = (task: ProjectTask) => busy || (isCollaboration && !selected.has(task.id) &&
    (!task.project_id || selected.size >= 10 || (selected.size > 0 && task.project_id !== selectedProjectId)));
  const toggleTask = (taskId: number) => onSelectionChange(selected.has(taskId) ? selectedTaskIds.filter((id) => id !== taskId) : [...selectedTaskIds, taskId]);
  const toggleVisible = () => {
    const visibleIds = visibleTasks.map((task) => task.id);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
    onSelectionChange(allVisibleSelected ? selectedTaskIds.filter((id) => !visibleIds.includes(id)) : Array.from(new Set([...selectedTaskIds, ...visibleIds])));
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-end bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:justify-center sm:p-4" role="presentation" onMouseDown={onClose}>
      <section className="flex max-h-[min(46rem,100dvh)] w-full flex-col rounded-t-3xl bg-white shadow-[0_24px_80px_rgba(15,23,42,0.28)] sm:max-w-3xl sm:rounded-2xl" role="dialog" aria-modal="true" aria-labelledby="task-session-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-600"><ListTodo size={20} /></span>
          <div className="min-w-0 flex-1"><h2 id="task-session-title" className="text-base font-semibold text-slate-900">{isCollaboration ? "从任务创建草稿" : "从任务创建会话"}</h2><p className="mt-1 text-xs leading-5 text-slate-500">{isCollaboration ? "选择同一项目下最多 10 项任务。任务文字会填入分工草稿，批准时才创建会话并派单。" : "每项任务将创建一个关联坤伴项目的空会话；内容和图片只进入草稿，不会自动发送或执行。"}</p></div>
          <button type="button" onClick={onClose} disabled={busy} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40" aria-label="关闭"><X size={17} /></button>
        </div>
        <div className="grid gap-2 border-b border-slate-100 p-4 sm:grid-cols-[12rem_minmax(0,1fr)] sm:px-5">
          <select value={projectFilter} onChange={(event) => onProjectFilter(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="all">全部坤伴项目</option>{projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
          <div className="relative"><Search size={15} className="absolute left-3 top-3 text-slate-400" /><input autoFocus value={search} onChange={(event) => onSearch(event.target.value)} placeholder="搜索任务标题、详情或工作项 ID" className="h-10 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm" /></div>
        </div>
        {error && <p role="alert" className="mx-4 mt-4 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 sm:mx-5">{error}</p>}
        <div className="workspace-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
          {!isCollaboration && !loading && visibleTasks.length > 0 && <label className="mb-2 flex cursor-pointer items-center gap-2 px-2 py-1 text-xs font-medium text-slate-500"><input type="checkbox" disabled={busy} checked={visibleTasks.every((task) => selected.has(task.id))} onChange={toggleVisible} /> 全选当前筛选结果（{visibleTasks.length}）</label>}
          {loading ? <div className="grid h-48 place-items-center text-sm text-slate-500"><LoaderCircle className="animate-spin text-blue-600" /></div> : visibleTasks.length === 0 ? <p className="py-12 text-center text-sm text-slate-400">没有符合条件的已关联任务。</p> : <div className="space-y-1">{visibleTasks.map((task) => <div key={task.id} className="flex items-center gap-3 rounded-xl border border-transparent p-3 hover:border-blue-100 hover:bg-blue-50/60"><label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 has-disabled:cursor-default has-disabled:opacity-60"><input type="checkbox" disabled={unavailable(task)} checked={selected.has(task.id)} onChange={() => toggleTask(task.id)} className="mt-1" /><span className="min-w-0 flex-1"><b className="block truncate text-sm text-slate-800">{task.title}</b><span className="mt-1 block truncate text-xs text-slate-500">{task.project_name || "未命名项目"}{task.work_item_id ? ` · #${task.work_item_id}` : ""}{task.status ? ` · ${task.status}` : ""}</span>{task.description && <span className="mt-1 block truncate text-xs text-slate-500">{task.description}</span>}</span></label><button type="button" disabled={busy} onClick={() => onPreview(task)} className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-200">查看详情</button></div>)}</div>}
        </div>
        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"><span className="text-xs text-slate-500">已选择 <b className="text-slate-800">{selectedTaskIds.length}</b> 项任务</span><div className="flex flex-col-reverse gap-2 sm:flex-row"><button type="button" onClick={onClose} disabled={busy} className="h-10 rounded-lg px-4 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40">取消</button><button type="button" onClick={onSubmit} disabled={busy || selectedTaskIds.length === 0} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus:outline-none focus:ring-4 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-300">{busy && <LoaderCircle size={16} className="animate-spin" />}{busy ? "正在准备…" : isCollaboration ? "生成分工草稿" : `创建 ${selectedTaskIds.length} 个草稿会话`}</button></div></div>
      </section>
    </div>
  );
}

function CanvasTaskInspector({ canvasId, run, task, projects, onChange, onReassigned, onOpenRun, onOpenNote, onAddress, onOpenSession }: {
  canvasId: string; run: CollaborationRun; task: CollaborationTask;
  projects: CodeProject[]; onOpenSession: (nodeId: string, sessionId: string) => void;
  onChange: (run: CollaborationRun) => void; onReassigned: (run: CollaborationRun) => void; onOpenRun: () => void; onOpenNote: () => void; onAddress: () => void;
}) {
  const dependencies = canvasTaskDependencies(run, task);
  const [showApproval, setShowApproval] = useState(false);
  return <section aria-label="协同任务详情" className="space-y-3 bg-slate-50 px-4 py-3 text-xs text-slate-700">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span role="status" className="font-semibold text-blue-700">{collaborationTaskLabel(task)}</span>
      <span>{collaborationAgentLabel(task.agent)} · 第 {task.attempt} 次</span>
      <CanvasTaskActions canvasId={canvasId} run={run} task={task} project={projects.find(project => project.id === task.project_id)} onChange={onChange} onReassigned={onReassigned} />
      {canFollowup(run, task) && <button type="button" onClick={onAddress} className="rounded-md px-2 py-1 font-medium text-blue-700 hover:bg-blue-50">补充指令</button>}
      <button type="button" onClick={onOpenNote} className="rounded-md px-2 py-1 font-medium text-blue-700 hover:bg-blue-50">写协作记录</button>
      <button type="button" onClick={onOpenRun} className="ml-auto rounded-md px-2 py-1 font-medium text-blue-700 hover:bg-blue-50">查看协同运行</button>
    </div>
    {task.area && <p className="font-medium text-indigo-700">{task.area}区{task.area_version != null && ` · 领取时的资料 v${task.area_version}`}</p>}
    {!!task.read_areas?.length && <p>额外读取区域 {task.read_areas.join("、")}</p>}
    {dependencies.length > 0 && <p>开始前等待 {dependencies.map(source => `${source.title}（${collaborationTaskLabel(source)}）`).join("、")}</p>}
    <CanvasTaskHandoffs canvasId={canvasId} runId={run.id} task={task} onOpenSession={onOpenSession} />
    <CanvasTaskDeliverables canvasId={canvasId} run={run} task={task} />
    <a href={`/chat?session=${encodeURIComponent(task.session_id)}`} target="_blank" rel="noopener"
      className="inline-flex items-center gap-1 text-blue-700 hover:underline"><ExternalLink size={12} />查看原会话</a>
    {task.error && <p className="text-rose-700">{task.error}</p>}
    <details onToggle={event => setShowApproval(event.currentTarget.open)}>
      <summary className="cursor-pointer">批准的任务说明{(run.materials?.length || (run.materials_version ?? 1) > 1) ? "与资料" : ""}</summary>
      <p className="mt-1 whitespace-pre-wrap break-words">{task.instruction}</p>
      {showApproval && <CanvasRunMaterials canvasId={canvasId} run={run} projects={projects} pinnedVersion={task.materials_version ?? run.materials_version ?? 1} />}
    </details>
  </section>;
}

function StatusDot({ stream }: { stream?: { status: string; unread: boolean } }) {
  const color = stream?.status === "streaming" ? "bg-blue-500 animate-pulse" : stream?.status === "error" ? "bg-rose-500" : stream?.unread ? "bg-amber-400" : "bg-emerald-500";
  return <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${color}`} />;
}

function taskDelivery(task: CollaborationTask, onStop?: () => Promise<void>) {
  return task.live_command_id ? { command_id: task.live_command_id, session_id: task.session_id,
    agent: supportedAgent(task.agent), stopping: task.stop_requested, onStop } : undefined;
}
function statusLabel(stream?: { status: string; unread: boolean }) {
  return stream?.status === "streaming" ? "运行中" : stream?.status === "error" ? "执行异常" : stream?.unread ? "有新结果" : "已同步";
}
function supportedAgent(agent?: string | null): ChatCompleteRequest["agent"] | undefined {
  return agent === "codex" || agent === "deepseek-harness" || agent === "codebuddy" ? agent : undefined;
}
function workflowStatusLabel(status?: string | null) {
  return status === "completed" ? "已完成" : status === "failed" ? "失败" : status === "stopped" ? "已停止" : status === "running" ? "运行中" : "未知";
}
function workflowStatusColor(status?: string | null) {
  return status === "completed" ? "bg-emerald-500" : status === "failed" ? "bg-rose-500" : status === "stopped" ? "bg-amber-500" : "bg-blue-500";
}
function formatWorkflowTime(value?: string | null) {
  return value ? new Date(value).toLocaleString() : "时间未知";
}
function modelLabel(session: SessionSummary, stream?: ChatStreamRecord) {
  const liveEvent = [...(stream?.events ?? [])].reverse().find((event) => event.model || event.model_id);
  const model = liveEvent?.model || liveEvent?.model_id || session.model || session.model_id;
  const agent = stream?.agent || session.agent;
  const agentLabel = agent === "codex" ? "Codex" : agent === "deepseek-harness" ? "DeepSeek Harness" : agent === "codebuddy" ? "CodeBuddy" : agent === "default" ? "普通模型" : agent;
  return [agentLabel, model].filter(Boolean).join(" · ") || "模型待确定";
}
function Empty({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="grid h-full place-items-center">
      <div className="text-center">
        <LayoutDashboard size={42} className="mx-auto text-slate-300" />
        <h2 className="mt-4 font-semibold">创建第一个多会话工作画布</h2>
        <p className="mt-2 text-sm text-slate-500">把相关会话集中到同一个空间，持续观察运行状态。</p>
        <button className="primary-button mt-5" onClick={onCreate}>
          <Plus size={14} />
          新建画布
        </button>
      </div>
    </div>
  );
}
function CreateCanvasDialog({ name, error, busy, onChange, onClose, onSubmit }: { name: string; error: string; busy: boolean; onChange: (value: string) => void; onClose: () => void; onSubmit: () => void }) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]" role="presentation" onMouseDown={onClose}>
      <section className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.28)]" role="dialog" aria-modal="true" aria-labelledby="create-canvas-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start gap-3 border-b border-slate-100 px-5 py-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-600">
            <LayoutDashboard size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="create-canvas-title" className="text-base font-semibold text-slate-900">
              新建工作画布
            </h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">为相关会话创建一个可拖拽、可持续追踪的协作空间。</p>
          </div>
          <button type="button" className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40" onClick={onClose} disabled={busy} aria-label="关闭">
            <X size={17} />
          </button>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
          className="p-5"
        >
          <label htmlFor="work-canvas-name" className="block text-sm font-medium text-slate-800">
            画布名称
          </label>
          <input id="work-canvas-name" autoFocus value={name} maxLength={160} onChange={(event) => onChange(event.target.value)} placeholder="例如：产品发布协作" className={`mt-2 h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:ring-4 ${error ? "border-rose-300 focus:border-rose-400 focus:ring-rose-50" : "border-slate-200 focus:border-blue-500 focus:ring-blue-50"}`} aria-describedby="work-canvas-name-hint work-canvas-name-error" />
          <div className="mt-2 flex items-center justify-between gap-3">
            <p id="work-canvas-name-hint" className="text-xs text-slate-500">
              名称最多 160 个字符，后续可随时重命名。
            </p>
            <span className="shrink-0 text-xs tabular-nums text-slate-400">{name.length}/160</span>
          </div>
          {error && (
            <p id="work-canvas-name-error" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700" role="alert">
              {error}
            </p>
          )}
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className="h-10 rounded-lg px-4 text-sm font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-40" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" disabled={busy || !name.trim()} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-4 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-300">
              {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Plus size={16} />} {busy ? "正在创建…" : "创建画布"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
function SessionPicker({ sessions, projects, projectId, query, onProjectChange, onQuery, onClose, onAdd, onCreate }: { sessions: SessionSummary[]; projects: CodeProject[]; projectId: string; query: string; onProjectChange: (value: string) => void; onQuery: (value: string) => void; onClose: () => void; onAdd: (session: SessionSummary) => void; onCreate: (projectId: number) => Promise<void> }) {
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const createEmptySession = async () => {
    const selectedProjectId = Number(projectId);
    if (!selectedProjectId) {
      setCreateError("请先选择一个坤伴项目，再新建会话。");
      return;
    }
    setCreating(true);
    setCreateError("");
    try {
      await onCreate(selectedProjectId);
    } catch (value) {
      setCreateError(value instanceof Error ? value.message : "新建会话失败，请稍后重试。");
    } finally {
      setCreating(false);
    }
  };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/40 p-4">
      <div className="w-full max-w-xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center border-b p-4">
          <div className="min-w-0">
            <h2 className="font-semibold">添加或新建会话</h2>
            <p className="mt-0.5 text-xs text-slate-500">已有会话可直接加入，也可以随时创建新的空会话。</p>
          </div>
          <button className="ml-auto icon-button" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="p-4">
          <label className="block text-xs font-medium text-slate-600">
            坤伴项目
            <select value={projectId} onChange={(event) => { onProjectChange(event.target.value); setCreateError(""); }} className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800">
              <option value="all">选择项目以新建或筛选</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.display_name || project.name}</option>)}
            </select>
          </label>
          <div className="mt-3 flex flex-col gap-3 rounded-xl border border-blue-100 bg-blue-50/60 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-800">新建空会话</p>
              <p className="mt-1 text-xs leading-5 text-slate-500">选择项目后创建一个新的会话节点，不会自动发送消息。</p>
            </div>
            <button type="button" onClick={() => void createEmptySession()} disabled={creating || projectId === "all"} className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:cursor-not-allowed disabled:bg-slate-300">
              {creating ? <LoaderCircle size={14} className="animate-spin" /> : <Plus size={14} />}
              {creating ? "正在打开…" : "新建并打开"}
            </button>
          </div>
          {createError && <p role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{createError}</p>}
          <div className="relative mt-3">
            <Search size={15} className="absolute left-3 top-3 text-slate-400" />
            <input autoFocus value={query} onChange={(e) => onQuery(e.target.value)} placeholder="筛选会话或内容" className="h-10 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm" />
          </div>
          <div className="workspace-scroll mt-3 max-h-96 space-y-1 overflow-y-auto">
            {sessions.map((session) => (
              <button key={session.id} onClick={() => void onAdd(session)} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-blue-50">
                <MessageSquare size={16} className="text-blue-500" />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-sm">{session.title}</b>
                  <span className="mt-1 block truncate text-xs text-slate-400">
                    {session.project_name || "未归属项目"} · {session.message_count} 条消息
                  </span>
                </span>
                <Plus size={15} />
              </button>
            ))}
            {sessions.length === 0 && (
              <div className="py-10 text-center">
                <p className="text-sm text-slate-400">没有可添加的会话</p>
                <p className="mt-1 text-xs text-slate-400">上方的“新建空会话”按钮可直接创建会话节点。</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
