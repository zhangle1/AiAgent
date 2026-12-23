import { exportName } from "@/components/performance-monitor/lib/branding";
export type * from "./performance-monitor-types";

import type { Target } from "./performance-monitor-types";

export function targetLabel(t: Target) {
  const scope = t.databases?.length ? " · " + (t.databases.length === 1 ? t.databases[0] : t.databases.length + " 个库") : "";
  return (t.projectName ? t.projectName + " / " : "") + t.name + scope + (t.paused ? "（已暂停）" : "");
}

export const performanceMonitorApi = "/api/v1/performance-monitor";


export const time = (t: number) =>
  new Date(t * 1000).toTimeString().slice(0, 8);
export const stamp = (t: number) =>
  new Date(t * 1000).toLocaleString("zh-CN", { hour12: false });
export const fixed = (n?: number | null) =>
  n == null ? "—" : Number(n.toFixed(1)).toString();
export function checkSession(res: Response) {
  if (res.status === 401) {
    throw new Error("登录已过期");
  }
  if (res.status === 403) throw new Error("当前账号无权执行此操作");
}
export type MonitorFailure = { stage: string; message: string; field?: string };

export class MonitorRequestError extends Error {
  constructor(readonly failure: MonitorFailure) {
    super(failure.message);
  }
}

export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(performanceMonitorApi + "/" + path, {
      method,
      signal,
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new MonitorRequestError({ stage: "service", message: "无法访问 AiAgent 后端，请检查平台服务和浏览器网络。" });
  }
  if (res.status === 429) throw new Error("操作频繁，请稍后再试");
  checkSession(res);
  if (res.status === 400) {
    const payload = await res.json().catch(() => null);
    if (typeof payload?.stage === "string" && typeof payload.message === "string") {
      throw new MonitorRequestError({
        stage: payload.stage,
        message: payload.message,
        field: typeof payload.field === "string" ? payload.field : undefined,
      });
    }
    throw new Error(typeof payload === "string" ? payload : "请求参数无效。");
  }
  if (!res.ok) throw new MonitorRequestError({ stage: "service", message: "AiAgent 后端暂时无法处理监测请求，请稍后重试。" });
  return res.status === 204 ? (undefined as T) : res.json();
}
export const query = (id: string, minutes: number, end?: number) =>
  "window?id=" +
  encodeURIComponent(id) +
  "&minutes=" +
  minutes +
  (end ? "&end=" + end : "");
export async function download(path: string) {
  const res = await fetch(performanceMonitorApi + "/" + path + "&export=true", {});
  checkSession(res);
  if (!res.ok) throw new Error("报告导出失败");
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.download = exportName("诊断报告-" + Date.now() + ".json");
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
