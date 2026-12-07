import { buildLoginRedirect } from "@/lib/auth-redirect";
import type { GitWorkspaceDiff } from "@/lib/code-repository-types";
import type { CollaborationProjectTaskDraft } from "@/lib/work-canvas-types";
import type { CanvasNote, CanvasNoteRequest, CanvasNoteSummary } from "@/lib/work-canvas-types";
import type { CanvasSubtaskDecision } from "@/lib/work-canvas-types";
import type { CanvasDispatchCapacity, CanvasTaskObservation, CanvasTaskReassignment } from "@/lib/work-canvas-types";
import type { CanvasDelivery, CanvasMaterialReference, CanvasMaterialSnapshot, CollaborationAction, CollaborationApproval, CollaborationDeliveryReceipt, CollaborationEventPage, CollaborationFollowupMode, CollaborationFollowupOptions, CollaborationLeadDraft, CollaborationRun, NodeExecutionAgent, WorkCanvasEdge, WorkCanvasNode, WorkCanvasSnapshot, WorkCanvasSummary, WorkflowExecution, WorkflowRun } from "@/lib/work-canvas-types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (response.status === 401 && typeof window !== "undefined") window.location.assign(buildLoginRedirect(window.location.pathname + window.location.search));
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : `工作画布请求失败（HTTP ${response.status}）。`);
  return payload as T;
}

export async function listWorkCanvases() { return (await request<{ canvases: WorkCanvasSummary[] }>("/api/v1/work-canvases")).canvases; }
export function createWorkCanvas(name: string) { return request<WorkCanvasSnapshot>("/api/v1/work-canvases", { method: "POST", body: JSON.stringify({ name }) }); }
export function getWorkCanvas(id: string) { return request<WorkCanvasSnapshot>(`/api/v1/work-canvases/${encodeURIComponent(id)}/snapshot`); }
export function renameWorkCanvas(id: string, name: string) { return request<{ ok: boolean }>(`/api/v1/work-canvases/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }); }
export function archiveWorkCanvas(id: string) { return request<{ ok: boolean }>(`/api/v1/work-canvases/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ is_archived: true }) }); }
export function addWorkCanvasNode(id: string, sessionId: string, x: number, y: number) { return request<WorkCanvasNode>(`/api/v1/work-canvases/${encodeURIComponent(id)}/nodes`, { method: "POST", body: JSON.stringify({ session_id: sessionId, position_x: x, position_y: y }) }); }
export function updateWorkCanvasNode(id: string, nodeId: string, payload: { role?: string; skills?: string[]; agent?: NodeExecutionAgent | null; model_id?: string | null }) { return request<WorkCanvasNode>(`/api/v1/work-canvases/${encodeURIComponent(id)}/nodes/${encodeURIComponent(nodeId)}`, { method: "PATCH", body: JSON.stringify(payload) }); }
export function removeWorkCanvasNode(id: string, nodeId: string) { return request<{ removed: boolean }>(`/api/v1/work-canvases/${encodeURIComponent(id)}/nodes/${encodeURIComponent(nodeId)}`, { method: "DELETE" }); }
export function saveWorkCanvasLayout(id: string, version: number, nodes: Array<{ id: string; position_x: number; position_y: number }>) { return request<{ version: number }>(`/api/v1/work-canvases/${encodeURIComponent(id)}/layout`, { method: "PATCH", body: JSON.stringify({ expected_version: version, nodes }) }); }
export function createDeliveryLink(canvasId: string, sourceNodeId: string, targetNodeId: string, label: string) { return request<WorkCanvasEdge>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/delivery-links`, { method: "POST", body: JSON.stringify({ source_node_id: sourceNodeId, target_node_id: targetNodeId, label }) }); }
export function createWorkflowLink(canvasId: string, sourceNodeId: string, targetNodeId: string) { return request<WorkCanvasEdge>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/workflow-links`, { method: "POST", body: JSON.stringify({ source_node_id: sourceNodeId, target_node_id: targetNodeId }) }); }
export function prepareWorkflowExecution(canvasId: string, nodeId: string) { return request<WorkflowExecution>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/execution`, { method: "POST" }); }
export async function completeWorkflowRunNode(canvasId: string, runId: string, nodeId: string, status: "completed" | "failed" | "stopped", error?: string) { return (await request<{ executions: WorkflowExecution[] }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/workflow-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/complete`, { method: "POST", body: JSON.stringify({ status, error }) })).executions; }
export async function registerCompletedWorkflowNode(canvasId: string, nodeId: string) { return (await request<{ executions: WorkflowExecution[] }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/execution-completed`, { method: "POST" })).executions; }
export async function listWorkflowRuns(canvasId: string) { return (await request<{ runs: WorkflowRun[] }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/workflow-runs`)).runs; }
export function listCollaborationRuns(canvasId: string, signal?: AbortSignal) {
  return request<{ runs: CollaborationRun[]; capacity?: CanvasDispatchCapacity | null }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs`, { signal });
}
export function listCollaborationEvents(canvasId: string, runId: string, after: number, signal: AbortSignal) {
  const query = new URLSearchParams({ run_id: runId, after: String(after) });
  return request<CollaborationEventPage>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-events?${query}`, { signal });
}
export function observeCanvasTask(canvasId: string, runId: string, nodeId: string, attempt: number, after: number, signal: AbortSignal) {
  return request<CanvasTaskObservation>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/attempts/${attempt}/output?after=${after}`, { signal });
}
export function appendCanvasAreaNote(canvasId: string, runId: string, note: { command_id: string; area: string; text: string; file?: string; task_id?: string }) {
  return request<CollaborationRun>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/area-notes`,
    { method: "POST", body: JSON.stringify(note) });
}
export function getCollaborationLeadDraft(canvasId: string, runId: string) {
  return request<CollaborationLeadDraft>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/lead-draft`);
}
export function previewCanvasMaterial(canvasId: string, reference: CanvasMaterialReference, signal: AbortSignal) {
  return request<CanvasMaterialSnapshot>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-materials/preview`,
    { method: "POST", body: JSON.stringify(reference), signal });
}
export function getFrozenCanvasMaterial(canvasId: string, runId: string, version: string, signal: AbortSignal) {
  return request<CanvasMaterialSnapshot>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/materials/${encodeURIComponent(version)}`, { signal });
}
export function listCanvasMaterialVersion(canvasId: string, runId: string, version: number, signal: AbortSignal) {
  return request<{ materials: CanvasMaterialSnapshot[] }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/material-revisions/${version}`, { signal });
}
export function reviseCanvasMaterials(canvasId: string, runId: string, body: { command_id: string; materials_version: number; materials: CanvasMaterialReference[] }) {
  return request<CollaborationRun>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/material-revisions`,
    { method: "POST", body: JSON.stringify(body) });
}
export function getCanvasHandoffReply(canvasId: string, runId: string, nodeId: string, attempt: number, sourceNodeId: string, signal: AbortSignal) {
  return request<{ output: string; truncated: boolean }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/attempts/${attempt}/handoffs/${encodeURIComponent(sourceNodeId)}/reply`, { signal });
}
export function getCanvasTaskDeliverable(canvasId: string, runId: string, nodeId: string, attempt: number, id: string, signal: AbortSignal) {
  return request<{ markdown: string }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/attempts/${attempt}/deliverables/${encodeURIComponent(id)}`, { signal });
}
export function publishCollaborationAnnouncement(canvasId: string, runId: string, commandId: string, text: string) {
  return request<CollaborationRun>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/announcements`,
    { method: "POST", body: JSON.stringify({ command_id: commandId, text }) });
}
export function reviseCollaborationGoal(canvasId: string, runId: string, commandId: string, goalVersion: number, text: string) {
  return request<CollaborationRun>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/goal-revisions`,
    { method: "POST", body: JSON.stringify({ command_id: commandId, goal_version: goalVersion, text }) });
}
export function publishCanvasNote(canvasId: string, runId: string, nodeId: string, input: CanvasNoteRequest) {
  return request<CanvasNote>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/notes`,
    { method: "POST", body: JSON.stringify(input) });
}
export async function listCanvasNotes(canvasId: string, projectId?: number) {
  const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  return (await request<{ notes: CanvasNoteSummary[] }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-notes${query}`)).notes;
}
export function decideCanvasSubtask(canvasId: string, runId: string, proposalId: string, input: CanvasSubtaskDecision) {
  const url = `/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/subtask-proposals/${encodeURIComponent(proposalId)}/decision`;
  return request<CollaborationRun>(url, { method: "POST", body: JSON.stringify(input) });
}
export function reassignCanvasTask(canvasId: string, runId: string, nodeId: string, input: CanvasTaskReassignment) {
  return request<CollaborationRun>(`${collaborationNodeUrl(canvasId, runId, nodeId)}/reassignment`, {
    method: "POST", body: JSON.stringify(input),
  });
}
export function getCollaborationWriteDiff(canvasId: string, runId: string, nodeId: string, path: string, signal: AbortSignal) {
  const query = new URLSearchParams({ path });
  return request<GitWorkspaceDiff>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/write-diff?${query}`, { signal });
}
function collaborationChangeSetUrl(canvasId: string, runId: string, nodeId: string) {
  return `/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/change-set`;
}
function collaborationNodeUrl(canvasId: string, runId: string, nodeId: string) {
  return `/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}`;
}
export function getCollaborationFollowupOptions(canvasId: string, runId: string, nodeId: string, signal: AbortSignal) {
  return request<CollaborationFollowupOptions>(`${collaborationNodeUrl(canvasId, runId, nodeId)}/followup-options`, { signal });
}
export function submitCollaborationFollowup(canvasId: string, runId: string, nodeId: string, input: {
  command_id: string; attempt: number; mode: CollaborationFollowupMode; text: string;
}) {
  return request<CollaborationRun>(`${collaborationNodeUrl(canvasId, runId, nodeId)}/followups`, { method: "POST", body: JSON.stringify(input) });
}
export async function getCollaborationChangeSet(canvasId: string, runId: string, nodeId: string, signal: AbortSignal) {
  return (await request<{ delivery: CollaborationDeliveryReceipt | null }>(collaborationChangeSetUrl(canvasId, runId, nodeId), { signal })).delivery;
}
export function registerCollaborationChangeSet(canvasId: string, runId: string, nodeId: string) {
  return request<CollaborationDeliveryReceipt>(collaborationChangeSetUrl(canvasId, runId, nodeId), { method: "POST" });
}
export function approveCollaboration(canvasId: string, plan: CollaborationApproval) {
  return request<CollaborationRun>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs`, { method: "POST", body: JSON.stringify(plan) });
}
export function previewCollaborationProjectTasks(canvasId: string, taskIds: number[]) {
  return request<CollaborationProjectTaskDraft>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-task-draft`, {
    method: "POST", body: JSON.stringify({ task_ids: taskIds }),
  });
}
export function changeCollaboration(canvasId: string, run: CollaborationRun, action: CollaborationAction,
  task?: { node_id: string; attempt: number }, acceptanceComment?: string) {
  return request<CollaborationRun>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/collaboration-runs/${encodeURIComponent(run.id)}/actions`, {
    method: "POST", body: JSON.stringify({ version: run.version, action, node_id: task?.node_id, attempt: task?.attempt, acceptance_comment: acceptanceComment }),
  });
}
export function deleteWorkCanvasLink(canvasId: string, linkId: string) { return request<{ removed: boolean }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/links/${encodeURIComponent(linkId)}`, { method: "DELETE" }); }
export function deleteDeliveryLink(canvasId: string, linkId: string) { return request<{ removed: boolean }>(`/api/v1/work-canvases/${encodeURIComponent(canvasId)}/delivery-links/${encodeURIComponent(linkId)}`, { method: "DELETE" }); }
export function sendCanvasDelivery(linkId: string, content: string, senderNote: string, runSuggested: boolean) { return request<CanvasDelivery>("/api/v1/work-canvases/deliveries", { method: "POST", body: JSON.stringify({ link_id: linkId, content, sender_note: senderNote, run_suggested: runSuggested }) }); }
export async function getCanvasInbox(sessionId: string) { return (await request<{ deliveries: CanvasDelivery[] }>(`/api/v1/work-canvases/sessions/${encodeURIComponent(sessionId)}/inbox`)).deliveries; }
export function decideCanvasDelivery(deliveryId: string, decision: "accepted" | "ignored") { return request<{ ok: boolean }>(`/api/v1/work-canvases/deliveries/${encodeURIComponent(deliveryId)}/decision`, { method: "POST", body: JSON.stringify({ decision }) }); }
