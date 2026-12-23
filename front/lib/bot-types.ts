import type { ChatFileAttachment, ChatImageAttachment } from "./chat-api";
export type BotContact = {
  id: string; name: string; online: boolean; idle?: boolean; customer?: boolean; admin?: boolean;
  projects: number[]; activeProjects: string[]; sessions: number; activity?: string | null; otherWork?: boolean;
};
export type BotDirectory = { contacts: BotContact[]; rooms: BotRoom[]; projects: { id: number; name: string }[] };
export type TeamEvent = { kind: "ready" | "activity" | "progress" | "room" | "read"; id?: string; room?: BotRoom | null; version?: number };
export type BotMedia = { images: ChatImageAttachment[]; files: ChatFileAttachment[] };
export type BotTemplate = { id: string; name: string; category: string; summary: string; role: string; example: string; firstStep: string; checklist: string[]; requires: string | null };
export type BotModel = { id: string; name: string; provider: "codex" | "llm"; efforts: string[] | null; defaultEffort: string | null };
export type BotModelCatalog = { models: BotModel[]; codexUnavailable: string | null };
export type BotSelection = { model: string; effort: string | null };
export type BotRoom = {
  id: string; projectId: number; name: string; template: string; model: string;
  members: string[]; preview: string; updatedAt: string; effort: string | null;
  people: string[]; isOwner: boolean; direct: boolean; version: number; unread: boolean;
  revision: number; replyTo: string;
  enabled: boolean; computer: string; autoMemory: boolean; patrolHours: number; inactiveDays: number;
};
export type BotSettings = Partial<Pick<BotRoom, "name" | "enabled" | "computer" | "autoMemory" | "patrolHours" | "inactiveDays">>;
export type BotGroupSettings = Pick<BotRoom, "members" | "replyTo"> & { people?: string[] };
export type BotLibrary = { templates: BotTemplate[]; models: { id: string; name: string }[]; rooms: BotRoom[] };
export type BotCreate = Pick<BotRoom, "projectId" | "name" | "template" | "members"> & BotSelection & { role: string; clientId: string; replyTo?: string; people?: string[] };
export type BotFile = { fileName: string; version: number; body: string; createdAt: string };
export type BotRun = {
  elapsedMs: number; model: string | null; effort: string | null; codex: boolean; toolCalls: number;
};
export type BotMessage = {
  run?: BotRun | null;
  senderName: string | null; mine: boolean; attachments?: BotMedia | null;
  id: number; botId: string | null; parentId: number; retryOf: number; body: string; createdAt: string;
  model: string | null; effort: string | null;
  botName: string | null; botTemplate: string | null; canRetry: boolean; trace: string[];
  state: "sent" | "queued" | "running" | "completed" | "stopping" | "stopped" | "failed" | "uncertain";
};
export type BotSuggestion = { key: string; title: string; reason: string; source: string; draft: string };
export type BotDetail = {
  room: BotRoom; project: string; members: BotRoom[]; files: BotFile[]; messages: BotMessage[];
  people: { id: string; name: string }[];
  host: { id: string; label: string };
  checkedAt: string | null; suggestion: BotSuggestion | null; hasOlder: boolean;
};
