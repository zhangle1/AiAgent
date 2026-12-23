import type { Binding } from "@/components/image-studio/document";
export type DesignImageRequest = {
  provider: "codex";
  codexModelId?: string;
  prompt: string;
  size: "1024x1024" | "1536x1024" | "1024x1536";
  transparent: boolean;
  reference?: string;
};

export type ImagePart = {
  name: string; purpose: string; prompt: string; transparent: boolean;
  x: number; y: number; w: number; h: number;
};
export type ImagePlan = { intent: "edit" | "generate"; summary: string; style: string; layers: ImagePart[] };
type PlanContext = { mode: "layers" | "auto"; available: number; canvas: string; separateText: boolean };

export async function planImages(project: number, body: DesignImageRequest, plan: PlanContext, signal: AbortSignal) {
  const response = await fetch("/api/v1/image-studio/generate?operation=plan&project=" + project, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, plan }), signal,
  });
  if (response.status === 403) throw Error("没有该项目的生图权限");
  const result = await response.json().catch(() => null);
  if (!response.ok) throw Error(result?.message || "Codex 分层规划失败，请检查后端版本。");
  const data: ImagePlan = result;
  if (!data || !Array.isArray(data.layers) || data.layers.length > plan.available ||
      !(data.intent === "edit" && !data.layers.length && plan.mode === "auto" ||
        data.intent === "generate" && data.layers.length > 0) ||
      data.layers.some((p, i) => !p?.name || !p.prompt || !p.purpose || typeof p.transparent !== "boolean" ||
        (i > 0 && !p.transparent) || ![p.x,p.y,p.w,p.h].every(Number.isFinite) ||
        p.x < 0 || p.y < 0 || p.w <= 0 || p.h <= 0 || p.x + p.w > 100.01 || p.y + p.h > 100.01))
    throw Error("分层方案不完整或超出工程容量，未启动生图。");
  return data;
}

async function png(response: Response) {
  if (response.status === 403) throw Error("没有该项目的生图权限");
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/png") {
    const data = await response.json().catch(() => null);
    throw Error(data?.message || "无法读取图片，请检查服务和版本（" + response.status + "）");
  }
  return "data:image/png;base64," + await asBase64(await response.blob());
}

export async function generateImage(project: number, body: DesignImageRequest, signal: AbortSignal) {
  return png(await fetch("/api/v1/image-studio/generate?project=" + project, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  }));
}

export async function expoImage(asset: string, signal: AbortSignal) {
  return png(await fetch("/image-studio/expo/" + asset + ".png", { signal }));
}

export type Entry = { name: string; folder: boolean; hash: string };
export type Snapshot = { head: string; entries: Entry[] };
export type Change = { path: string; content: string | null };
export type Receipt = { sha: string; target: string; ticket: string; pushed: boolean };
async function call<T>(b: Binding, op: string, body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/v1/image-studio/" + b.project + "/" + b.repo + "/" + op, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ branch: b.branch, ...body }),
    signal,
  });
  if (response.status === 403) throw Error("没有项目访问或提交权限");
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Error(data?.message || "仓库请求失败 " + response.status);
  return data;
}
export async function tree(b: Binding, directory: string, refresh = false, signal?: AbortSignal) {
  return call<Snapshot>(
    b,
    refresh ? "refresh" : "tree",
    { directory, head: refresh ? undefined : b.head || undefined },
    signal,
  );
}
export async function readDesign(b: Binding, path: string) {
  const data = await call<{ content: string; hash: string; head: string }>(b, "file", { path, head: b.head });
  const bytes = Uint8Array.from(atob(data.content), (c) => c.charCodeAt(0));
  return new File([bytes], path.split("/").pop()!);
}
export async function watchDesign(b: Binding, path: string, stamp: string, signal: AbortSignal) {
  const data = await call<{ content: string; hash: string; head: string }>(
    b,
    "watch",
    { path, head: b.head, stamp },
    signal,
  );
  return {
    stamp: data.hash,
    file: data.content
      ? new File([Uint8Array.from(atob(data.content), (c) => c.charCodeAt(0))], path.split("/").pop()!)
      : undefined,
  };
}
export function commitDesign(b: Binding, target: string, message: string, files: Change[]) {
  return call<Receipt>(b, "commit", { head: b.head, directory: b.root, target, message, files });
}
export function pushDesign(b: Binding, receipt: Receipt) {
  return call<Receipt>(b, "push", { target: receipt.target, ticket: receipt.ticket });
}
export function asBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(Error("无法读取文件"));
    reader.readAsDataURL(blob);
  });
}
