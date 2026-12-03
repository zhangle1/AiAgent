import type { FeedbackCategory, FeedbackDetail, FeedbackPage, FeedbackStatus } from "./feedback-types";

const root = "/api/v1/feedback";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, cache: "no-store" });
  if (response.ok) return response.json() as Promise<T>;
  const error = await response.json().catch(() => null);
  if (response.status === 413) throw new Error("附件上传总量超限。");
  throw new Error(error?.message ?? `工单操作失败（HTTP ${response.status}）。`);
}

export function listFeedback(status: FeedbackStatus | "", mine: boolean, offset: number, signal: AbortSignal) {
  const params = new URLSearchParams({ mine: String(mine), offset: String(offset) });
  if (status) params.set("status", status);
  return request<FeedbackPage>(`${root}?${params}`, { signal });
}

export function getFeedback(id: string, signal: AbortSignal) {
  return request<FeedbackDetail>(`${root}/${encodeURIComponent(id)}`, { signal });
}

export function createFeedback(data: { title: string; category: FeedbackCategory; description: string; files: File[] }) {
  const body = new FormData();
  body.set("title", data.title);
  body.set("category", data.category);
  body.set("description", data.description);
  for (const file of data.files) body.append("files", file);
  return request<FeedbackDetail>(root, { method: "POST", body });
}

export function updateFeedback(id: string, data: { status: FeedbackStatus; resolution: string; version: number }) {
  return request<FeedbackDetail>(`${root}/${encodeURIComponent(id)}/status`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
}

export function feedbackAttachmentUrl(ticketId: string, attachmentId: string, preview = false) {
  return `${root}/${encodeURIComponent(ticketId)}/attachments/${encodeURIComponent(attachmentId)}${preview ? "?preview=true" : ""}`;
}
