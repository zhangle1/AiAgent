import { buildLoginRedirect } from "./auth-redirect";
import type { BotCreate, BotDirectory, BotMedia, BotDetail, BotFile, BotGroupSettings, BotLibrary, BotMessage, BotModelCatalog, BotRoom, BotSettings, BotSelection } from "./bot-types";

export class BotRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(path: string, body?: object, method = body ? "POST" : "GET", signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/v1/bots/" + path, {
    method, signal, cache: "no-store", headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (response.status === 401) window.location.assign(buildLoginRedirect(location.pathname + location.search));
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new BotRequestError(data?.message || "Bot 服务暂时不可用，请稍后重试。", response.status);
  return data;
}

const room = (id: string) => "rooms/" + encodeURIComponent(id);
export const bots = {
  events: () => new EventSource("/api/v1/bots/events"),
  inbox: () => request<BotRoom[]>("inbox"),
  read: (id: string, version: number) => request<{ ok: boolean }>(room(id) + "/read", { version }),
  heartbeat: (idleSeconds: number, signal: AbortSignal, activity?: string) => request("heartbeat", { idleSeconds, activity }, "POST", signal),
  directory: () => request<BotDirectory>("directory"),
  contacts: () => request<BotDirectory["contacts"]>("contacts"),
  direct: (userId: string) => request<BotRoom>("direct", { userId }),
  live: (id: string) => request<{ latest: number; revision: number; rows: Pick<BotMessage, "id" | "state" | "body" | "trace" | "run">[] }>(room(id) + "/live"),
  image: (id: string, post: number, image: string) => "/api/v1/bots/" + room(id) + "/entries/" + post + "/images/" + encodeURIComponent(image),
  models: () => request<BotModelCatalog>("models"),
  configure: (id: string, settings: BotSettings) => request<BotRoom>(room(id) + "/settings", settings, "PUT"),
  setModel: (id: string, selection: BotSelection) => request<BotRoom>(room(id) + "/model", selection, "PUT"),
  library: () => request<BotLibrary>("library"),
  progress: (id: string) => request<Pick<BotMessage, "id" | "state" | "body" | "trace" | "run">[]>(room(id) + "/progress"),
  create: (input: BotCreate) => request<BotRoom>("rooms", input),
  detail: (id: string, before?: number) => request<BotDetail>(room(id) + (before ? "?before=" + before : "")),
  updateGroup: (id: string, revision: number, settings: BotGroupSettings) =>
    request<BotRoom>(room(id) + "/group", { revision, ...settings }, "PUT"),
  send: (id: string, clientId: string, body: string, revision: number, recipients?: string[], media?: BotMedia, target?: string) =>
    request<{ id: number }>(room(id) + "/messages", { clientId, body, revision, recipients, target, imageIds: media?.images.map(i => i.id), fileIds: media?.files.map(f => f.id) }),
  control: (id: string, entry: number, action: "stop" | "retry") => request(room(id) + "/turns/" + entry + "/" + action, {}),
  save: (id: string, file: BotFile) => request<BotFile>(room(id) + "/files", file, "PUT"),
  history: (id: string, file: string) => request<BotFile[]>(room(id) + "/history?file=" + encodeURIComponent(file)),
  patrol: (id: string) => request(room(id) + "/patrol", {}),
  dismiss: (id: string, key: string) => request(room(id) + "/dismiss", { key }),
};
export const botRefresh = () => window.dispatchEvent(new Event("aiagent:bots-changed"));

// crypto.randomUUID isn't exposed on HTTP intranet hosts.
export function botClientId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function botTime(value: string, date = false) {
  return new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", ...(date && { month: "numeric", day: "numeric" }), hour: "2-digit", minute: "2-digit",
  });
}
