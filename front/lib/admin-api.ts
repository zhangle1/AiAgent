import type { SessionDetail, SessionSummary } from "@/lib/session-api";
import type { ChatUploadFile } from "@/lib/chat-api";

export type AdminUser = { id: string; username: string; alias?: string | null; role: string; is_disabled: boolean; can_commit_code: boolean; created_at: string; project_ids: number[] };
export type AdminSession = SessionSummary & { user_id: string; username: string };
export type { AdminUsageReport } from "./admin-usage-types";
import type { AdminUsageReport, AdminUsageFilters } from "./admin-usage-types";
import type { AdminHealthHistory, AdminHealthSnapshot, HealthHistoryPeriod } from "./admin-health-types";

export class AdminApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new AdminApiError(typeof payload.message === "string" ? payload.message : `请求失败（HTTP ${response.status}）`, response.status);
  return payload as T;
}

export async function getAdminHealth(signal: AbortSignal) {
  const snapshot = await request<AdminHealthSnapshot>("/api/v1/admin/health", { signal });
  if (!snapshot?.sampled_at_utc || !snapshot.database || !snapshot.delivery || !snapshot.runtime) {
    throw new Error("健康度接口返回了无效数据。");
  }
  return snapshot;
}

export async function getAdminHealthHistory(period: HealthHistoryPeriod, through: string, signal: AbortSignal) {
  const query = new URLSearchParams({ period });
  if (through) query.set("through", through);
  const result = await request<AdminHealthHistory>(`/api/v1/admin/health/history?${query}`, { signal });
  if (result?.period !== period || !Array.isArray(result.periods)) throw new Error("健康度历史接口返回了无效数据。");
  return result;
}

export function getAdminUsers() { return request<AdminUser[]>("/api/v1/admin/users"); }
type Permissions = { role: import("./auth-api").AccountRole; alias?: string; project_ids: number[]; can_commit_code: boolean };
export function createAdminUser(payload: { username: string; password: string; role?: Permissions["role"] } & Omit<Permissions, "role">) {
  return request<AdminUser>("/api/v1/admin/users", { method: "POST", body: JSON.stringify(payload) });
}
export function updateAdminUserPermissions(id: string, payload: Permissions) {
  return request<AdminUser>(`/api/v1/admin/users/${encodeURIComponent(id)}/permissions`, { method: "PUT", body: JSON.stringify(payload) });
}
export function updateAdminUserAlias(userId: string, alias: string) { return request<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/alias`, { method: "PUT", body: JSON.stringify({ alias }) }); }
export function updateAdminUserProjects(userId: string, projectIds: number[]) { return request<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/projects`, { method: "PUT", body: JSON.stringify({ project_ids: projectIds }) }); }
export function updateAdminUserCodeCommitPermission(userId: string, canCommitCode: boolean) { return request<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/code-commit-permission`, { method: "PUT", body: JSON.stringify({ can_commit_code: canCommitCode }) }); }
export function resetAdminUserPassword(userId: string, password: string) { return request<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`, { method: "POST", body: JSON.stringify({ password }) }); }
export function updateAdminUserStatus(userId: string, isDisabled: boolean) { return request<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/status`, { method: "PUT", body: JSON.stringify({ is_disabled: isDisabled }) }); }
export async function importAdminUsers(file: File) {
  const data = new FormData(); data.append("file", file);
  const response = await fetch("/api/v1/admin/users/import", { method: "POST", body: data });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : `请求失败（HTTP ${response.status}）`);
  return payload as { created_count: number; errors: string[] };
}
export const adminUserImportTemplateUrl = "/api/v1/admin/users/import-template";
export function getAdminSessions(userId?: string, offset = 0, ascending = false) { return request<AdminSession[]>(`/api/v1/admin/sessions?${new URLSearchParams({ limit: "50", offset: String(offset), ascending: String(ascending), ...(userId ? { user_id: userId } : {}) })}`); }
export function getAdminSession(userId: string, sessionId: string) { return request<SessionDetail>(`/api/v1/admin/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`); }
export function getAdminUsage(period: "day" | "week" | "month" | "year", days: number, userId?: string, filters: AdminUsageFilters = {}, signal?: AbortSignal) {
  return request<AdminUsageReport>(`/api/v1/admin/usage?${new URLSearchParams({ period, days: String(days), ...(userId ? { user_id: userId } : {}), ...filters })}`, { signal });
}

export async function exportAdminUsage(report: AdminUsageReport, userId?: string, projectId?: string) {
  const endDate = new Date(Date.parse(report.to) - 86400000).toISOString().slice(0, 10);
  const query = new URLSearchParams({ period: report.period, start_date: report.from.slice(0, 10), end_date: endDate,
    ...(userId ? { user_id: userId } : {}), ...(projectId ? { project_id: projectId } : {}) });
  const response = await fetch(`/api/v1/admin/usage/export?${query}`, { cache: "no-store" });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(typeof payload.message === "string" ? payload.message : `导出失败（HTTP ${response.status}）`);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `用户流量_${report.from.slice(0, 10)}_${endDate}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function getAdminUploads(filters: { userId?: string; keyword?: string; kind?: string; sessionId?: string } = {}) { return request<ChatUploadFile[]>(`/api/v1/admin/uploads?${new URLSearchParams({ limit: "200", ...(filters.userId ? { user_id: filters.userId } : {}), ...(filters.keyword ? { keyword: filters.keyword } : {}), ...(filters.kind ? { kind: filters.kind } : {}), ...(filters.sessionId ? { session_id: filters.sessionId } : {}) })}`); }
export function adminChatUploadContentUrl(attachmentId: string, userId: string) { return `/api/v1/admin/uploads/${encodeURIComponent(attachmentId)}/content?user_id=${encodeURIComponent(userId)}`; }
