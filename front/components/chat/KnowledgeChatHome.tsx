"use client";


import dynamic from "next/dynamic";
import type { ReadingCapture } from "@/components/reading/ReadingPdf";
import { ReadingComposer, ReadingHeader, ReadingWelcome } from "@/components/reading/ReadingComposer";
import type { ReadingBook, ReadingMode } from "@/lib/reading-types";
import { newReadingSession, nextReadingPage, type ExplanationStyle } from "@/lib/reading";
import { getChatSkills } from "@/lib/chat-skill-api";
import type { ChatSkill, ChatSkillReference } from "@/lib/chat-skill-types";
import { skillCommand, filterChatSkills } from "@/lib/chat-skill-command";
import { matchesChatProjectSearch } from "@/lib/chat-project-search";
import { ChatSkillPicker, ChatSkillPreview } from "@/components/chat/ChatSkillPicker";
import { ChatGoalPanel } from "@/components/chat/ChatGoalPanel";
import { chatPrototypeOutputs, type ChatPrototypeOutput } from "@/lib/chat-prototype";
import { ChatCollaborationDialog } from "@/components/chat/ChatCollaborationDialog";
import { formatOntologyContext, ontologyApi } from "@/lib/ontology-api";
import type { OntologyAttachment, OntologyModel, OntologySummary } from "@/lib/ontology-types";
import { ChatComposerMenu } from "@/components/chat/ChatComposerMenu";
import { ChatModelPicker, ChatModelPickerButton, type ChatModelGroup, type ChatModelProvider } from "@/components/chat/ChatModelPicker";
import { useChatPromptSuggestion } from "@/components/chat/useChatPromptSuggestion";
import { ChatDrawingDialog } from "@/components/chat/ChatDrawingDialog";
import { ChatTimeline, type HistoryPage } from "./ChatTimeline";
import type { Question } from "./ChatMessageNavigation";
import { chatSurface, submitChatOnEnter } from "./ChatSurface";
import type { ChatGoalRequest } from "@/lib/chat-goal-types";
import { getChatClipboardFiles, isChatImageFile } from "@/lib/chat-clipboard";

import { memo, type FormEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePerformanceChatDraft } from "@/components/performance-monitor/PerformanceChatDraft";
import { performanceHandoffParam } from "@/lib/performance-monitor-report";
import { useRouter, useSearchParams } from "next/navigation";
import { Activity, ArrowUp, BookOpen, Braces, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Eye, FileCode2, FileText, FolderSearch, Globe2, ListTodo, Loader2, Menu, Mic, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Sparkles, Square, Terminal, UserRound, X, ZoomIn, ZoomOut } from "lucide-react";
import { isChatWorkbook, isOriginalFile, myChatUploadContentUrl, chatImagePreviewUrl, deleteChatFile, deleteChatImage, persistedChatImageUrl, uploadChatDrawing, uploadChatFile, uploadChatImage, type ChatDebugTraceEvent, type ChatFileAttachment, type ChatImageAttachment, type ChatStreamEvent, type CodexSandboxMode } from "@/lib/chat-api";
import { ChatDeliveryQueue } from "./ChatDeliveryQueue";
import { getChatRetryAction, useChatStreams, type ChatStreamRecord, type ObservedChatDelivery } from "@/components/chat/ChatStreamProvider";
import { ChatRetryNotice } from "@/components/chat/ChatRetryNotice";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { VisualizationToolbar } from "@/components/chat/visualization/VisualizationToolbar";

import { buildVisualizationMessage, type DiagramType } from "@/lib/chat-visualization";
import { ChatInspectorPanel, type ChatCodeFileReference } from "@/components/chat/ChatInspectorPanel";
import { ChatRuntimeToolbar } from "@/components/chat/ChatRuntimeToolbar";
import { ClientScanDialog } from "@/components/chat/ClientScanDialog";
import { getSettings } from "@/lib/api";
import { getKnowledgeBases, getKnowledgeResourceTree, scopedKnowledgeChapterReferences, type KnowledgeChapterReference } from "@/lib/knowledge-api";
import { getChatProjectReferences, getCodeProjects, getProjectMarkdownDocuments, resolveProjectCodeFileReference, resolveProjectDocumentReference } from "@/lib/code-repository-api";
import { getProjectTaskChatHandoff } from "@/lib/project-task-api";
import { activeModel, activeProfile, type Catalog, type CatalogModel } from "@/lib/settings-types";
import type { TranslationKey } from "@/i18n/dictionaries";
import type { KnowledgeBase, KnowledgeCitation, KnowledgeResourceNode } from "@/lib/knowledge-types";
import type { CodeProject, CodeProjectMarkdownDocument, CodeProjectReference, SelectedGitCommit } from "@/lib/code-repository-types";
import { useI18n } from "@/i18n/I18nProvider";
import { cancelAgentRun, getAgentRun, getQuestionIndex, getSession, getSessionDiagnostics, listAgentRuns, type AgentRunDetail, type AgentRunSummary, type ChatDebugTraceRecord, type SessionDetail } from "@/lib/session-api";
import { CODEX_POLICY_CHANGED_EVENT, getAgentProviderEnvironments, getCodexModelPolicy, getImageOcrPolicy, type AgentProviderEnvironment, type CodexModelPolicy, type ImageOcrPolicy } from "@/lib/agent-provider-api";

type InspectorTab = "workbook" | "preview" | "file" | "documents" | "chapter" | "uploads" | "tasks" | "terminal" | "ontology" | "prototype";

type ChatImagePreview = ChatImageAttachment & { previewUrl: string };

const ONTOLOGY_COMMAND_NAME = "/ontology";
const ONTOLOGY_COMMAND = /^\s*\/on(?:tology)?(?=\s|$)/i;

function isOntologyCommandPrefix(value: string) {
  const command = value.trim().toLowerCase();
  return command.startsWith("/on") && ONTOLOGY_COMMAND_NAME.startsWith(command);
}

type SlashProjectCommand = {
  start: number;
  end: number;
  query: string;
  kind: "projects" | "documents" | "prototypes";
};

export type EmbeddedPrototypeFile = {
  id: number;
  name: string;
  html: string;
};

type ChatMessage = {
  historyId?: number;
  previousId?: number;
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  label?: string | null;
  citations?: KnowledgeCitation[];
  model?: string | null;
  status?: "streaming" | "done" | "stopped" | "error";
  startedAt?: number;
  timestamp?: number;
  lastEventAt?: number;
  observedAt?: number;
  streamHealth?: ChatStreamRecord["health"];
  streamTerminalReason?: ChatStreamRecord["terminalReason"];
  connectionHeartbeat?: boolean;
  lastEventType?: ChatStreamEvent["type"];
  elapsedSeconds?: number;
  iteration?: number;
  llmCalls?: number;
  toolCalls?: number;
  totalTokens?: number;
  trace?: string[];
  agent?: "codex" | "deepseek-harness" | "codebuddy";
  modificationStatus?: string;
  attachments?: ChatImagePreview[];
  documentAttachments?: ChatFileAttachment[];
  markdownDocuments?: CodeProjectMarkdownDocument[];
  projectReferences?: CodeProjectReference[];
  skillInvocations?: ChatSkillReference[];
  debugTrace?: ChatDebugTraceEvent[];
};

type SessionDraft = { content: string; imageAttachments: ChatImageAttachment[]; imageWarning?: string };

const CHAT_DEBUG_STORAGE_PREFIX = "aiagent:chat-debug:";
const chatMessageTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function chatDebugStorageKey(sessionId: string | null) {
  return `${CHAT_DEBUG_STORAGE_PREFIX}${sessionId ?? "new"}`;
}

function createClientId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parseHistoryMessageTime(value: string): number {
  // Stored chat messages use UTC, even when the database round-trip drops the zone suffix.
  const hasNoZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value);
  return Date.parse(hasNoZone ? `${value}Z` : value);
}

const historyPageSize = 50;

function mergePage(current: ChatMessage[], incoming: ChatMessage[]) {
  const seen = new Set(current.map(row => row.historyId));
  const added = incoming.filter(row => !seen.has(row.historyId));
  if (!added.length) return current;
  const merged: ChatMessage[] = [];
  let i = 0;
  for (const row of current) {
    while (i < added.length && added[i].historyId! < (row.historyId ?? Infinity)) merged.push(added[i++]);
    merged.push(row);
  }
  return merged.concat(added.slice(i));
}

function toHistoryMessages(session: SessionDetail): ChatMessage[] {
  return session.messages.map((message, index) => ({
    historyId: message.id,
    previousId: index ? session.messages[index - 1].id : session.previous_message_id ?? undefined,
    id: String(message.id),
    role: message.role,
    content: message.content,
    timestamp: parseHistoryMessageTime(message.created_at),
    thinking: message.thinking ?? undefined,
    citations: message.citations ?? undefined,
    model: message.metadata?.model ?? null,
    attachments: message.metadata?.attachments?.map((attachment) => ({
      ...attachment,
      previewUrl: persistedChatImageUrl(session.id, attachment.id),
    })),
    documentAttachments: message.metadata?.document_attachments,
    skillInvocations: message.metadata?.skill_invocations ?? (message.metadata?.skill_invocation ? [message.metadata.skill_invocation] : []),
    status: "done",
  }));
}

function sessionDraft(preferences: Record<string, unknown>): SessionDraft | null {
  const draft = preferences.draft;
  if (!draft || typeof draft !== "object") return null;
  const value = draft as { content?: unknown; image_attachments?: unknown; image_warning?: unknown };
  if (typeof value.content !== "string" || !value.content.trim()) return null;
  const imageAttachments = Array.isArray(value.image_attachments)
    ? value.image_attachments.filter((item): item is ChatImageAttachment => Boolean(item && typeof item === "object" && typeof (item as ChatImageAttachment).id === "string" && typeof (item as ChatImageAttachment).file_name === "string" && typeof (item as ChatImageAttachment).content_type === "string" && typeof (item as ChatImageAttachment).size_bytes === "number")).slice(0, 4)
    : [];
  return { content: value.content, imageAttachments, imageWarning: typeof value.image_warning === "string" ? value.image_warning : undefined };
}

function applyStreamEvent(message: ChatMessage, event: ChatStreamEvent, t: (key: TranslationKey) => string): ChatMessage {
  if (event.type === "debug_trace" && event.debug_trace)
    return {
      ...message,
      debugTrace: [...(message.debugTrace ?? []), event.debug_trace],
    };
  const stats = event.metadata ? extractRunStats(event.metadata) : {};
  if (event.type === "label")
    return {
      ...message,
      label: event.label ?? null,
      trace: appendTrace(message.trace, formatTraceEvent(event, t)),
      ...stats,
    };
  if (event.type === "thinking")
    return {
      ...message,
      thinking: `${message.thinking ?? ""}${event.content ?? ""}`,
      trace: appendTrace(message.trace, formatTraceEvent(event, t)),
      ...stats,
    };
  if (event.type === "content")
    return {
      ...message,
      content: `${message.content}${event.content ?? ""}`,
      model: event.model ?? message.model,
      ...stats,
    };
  if (event.type === "loop" || event.type === "tool" || event.type === "tool_result" || event.type === "tool_request")
    return {
      ...message,
      trace: appendTrace(message.trace, formatTraceEvent(event, t)),
      ...stats,
    };
  if (event.type === "sources" || event.type === "done")
    return {
      ...message,
      content: event.type === "done" && event.content && (event.metadata?.agent === "codex" || message.agent === "codex")
        ? event.content : message.content || event.content || "",
      citations: event.citations ?? message.citations,
      model: event.model ?? message.model,
      modificationStatus: stringifyMeta(event.metadata?.modification_status) || message.modificationStatus,
      label: event.label ?? message.label,
      status: event.type === "done" ? "done" : message.status,
      elapsedSeconds: stats.elapsedSeconds ?? Math.max(1, Math.round((Date.now() - (message.startedAt ?? Date.now())) / 1000)),
      ...stats,
    };
  if (event.type === "error")
    return {
      ...message,
      content: message.content || event.content || t("chat.searchFailed"),
      status: "error",
    };
  return message;
}

type StreamProjection = { count: number; last: ChatStreamEvent; message: ChatMessage };

function mergeStreamMessages(items: ChatMessage[], streams: ChatStreamRecord[], t: (key: TranslationKey) => string, projections: WeakMap<ChatStreamEvent, StreamProjection>): ChatMessage[] {
  if (!streams.length) return items;
  const hidden = new Set(streams.filter(stream => stream.deliveryState).map(stream => `stream:${stream.id}`));
  const next = items.filter(item => !hidden.has(item.id));
  for (const stream of streams) {
    if (stream.deliveryState) continue;
    const id = `stream:${stream.id}`;
    const initial: ChatMessage = {
      id,
      role: "assistant",
      content: "",
      thinking: "",
      trace: [],
      label: null,
      status: "streaming",
      startedAt: stream.startedAt,
      agent: stream.agent,
    };
    const first = stream.events[0];
    const cached = first && projections.get(first);
    const prefix = cached && stream.events[cached.count - 1] === cached.last ? cached : undefined;
    let message = prefix?.message ?? initial;
    for (let i = prefix?.count ?? 0; i < stream.events.length; i++) message = applyStreamEvent(message, stream.events[i], t);
    if (first && prefix?.count !== stream.events.length)
      projections.set(first, { count: stream.events.length, last: stream.events[stream.events.length - 1], message });
    const candidate = {
      ...message,
      status: stream.status,
      lastEventAt: stream.lastEventAt,
      timestamp: stream.status === "streaming" ? undefined : stream.observedAt,
      observedAt: stream.observedAt,
      streamHealth: stream.health,
      connectionHeartbeat: stream.connectionHeartbeat,
      streamTerminalReason: stream.terminalReason,
      lastEventType: stream.lastEventType,
      content: stream.status === "done" ? message.content.trim() || t("chat.emptyAnswer") : message.content,
      elapsedSeconds: stream.status === "streaming"
        ? Math.max(1, Math.round((stream.observedAt - stream.startedAt) / 1000))
        : message.elapsedSeconds ?? Math.max(1, Math.round((stream.observedAt - stream.startedAt) / 1000)),
    };
    const index = next.findIndex((item) => item.id === id);
    if (index >= 0) next[index] = { ...next[index], ...candidate };
    else {
      const persistedId = stream.status === "done" ? stream.events.find(event => event.type === "completed")?.metadata?.assistant_message_id : undefined;
      const alreadyPersisted = stream.status === "done" && next.some(item => item.role === "assistant" && item.status === "done" &&
        (persistedId != null ? item.id === String(persistedId) : !!candidate.content.trim() && item.content.trim() === candidate.content.trim()));
      if (alreadyPersisted) continue;
      const laterQuestion = stream.status === "error"
        ? next.findIndex(item => item.role === "user" && item.timestamp !== undefined && item.timestamp > stream.observedAt)
        : -1;
      if (laterQuestion >= 0) next.splice(laterQuestion, 0, candidate);
      else next.push(candidate);
    }
  }
  return next;
}

const ReadingPdf = dynamic(() => import("@/components/reading/ReadingPdf"), { ssr: false });

export function KnowledgeChatHome({ readingBook, embeddedSessionId, embedded = false, embeddedProjectId, embeddedProjectLocked = false, embeddedMessagePrefix, embeddedPrototypeFiles = [], onEmbeddedPrototypeReferenceSelect, embeddedCodexModelId, onEmbeddedCodexModelChange, observedCanvasDelivery }: { readingBook?: ReadingBook; embeddedSessionId?: string | null; embedded?: boolean; embeddedProjectId?: number | null; embeddedProjectLocked?: boolean; embeddedMessagePrefix?: string; embeddedPrototypeFiles?: EmbeddedPrototypeFile[]; onEmbeddedPrototypeReferenceSelect?: (id: number) => void; embeddedCodexModelId?: string | null; onEmbeddedCodexModelChange?: (modelId: string) => void; observedCanvasDelivery?: ObservedChatDelivery & { stopping?: boolean; onStop?: () => Promise<void> } } = {}) {
  const { t } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedSessionId = embedded ? (embeddedSessionId ?? null) : searchParams.get("session");
  // Keep the selected style when the first message assigns a session ID and remounts the composer.
  const [explanationStyle, setExplanationStyle] = useState<ExplanationStyle>("重点精读");
  const readingCapture = useRef<ReadingCapture>(null);
  const [readingMode, setReadingMode] = useState<ReadingMode>("read");
  const [readingPage, setReadingPage] = useState(readingBook?.progress?.page ?? 1);
  const [showReadingChat, setShowReadingChat] = useState(false);
  const readingDraft = useRef<{ key: string; input: string; images: ChatImagePreview[] } | null>(null);
  const performanceDrafts = usePerformanceChatDraft();
  const performanceDraftId = !readingBook && !embedded && !requestedSessionId ? searchParams.get(performanceHandoffParam) : null;
  const requestedTemplateHandoff = readingBook ? null : searchParams.get("template_handoff");
  const requestedProjectId = Number(searchParams.get("project")) || null;
  const requestedNewSessionKey = embedded ? null : searchParams.get("new");
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([]);
  const [knowledgeResourceNodes, setKnowledgeResourceNodes] = useState<KnowledgeResourceNode[]>([]);
  const [codeProjects, setCodeProjects] = useState<CodeProject[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [selectedKbNames, setSelectedKbNames] = useState<string[]>([]);
  const [selectedKnowledgeScopeUris, setSelectedKnowledgeScopeUris] = useState<string[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(embeddedProjectId ?? requestedProjectId);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(requestedSessionId);
  const [debugTraceEnabled, setDebugTraceEnabled] = useState(false);
  const [diagnosticDialogOpen, setDiagnosticDialogOpen] = useState(false);
  const [storedDiagnostics, setStoredDiagnostics] = useState<ChatDebugTraceRecord[]>([]);
  const [agentRuns, setAgentRuns] = useState<AgentRunSummary[]>([]);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [openContextPicker, setOpenContextPicker] = useState<"knowledge-scope" | "project" | null>(null);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [selectedCodexModelId, setSelectedCodexModelId] = useState("");
  const [selectedCodexReasoningEffort, setSelectedCodexReasoningEffort] = useState("");
  const [codexFastMode, setCodexFastMode] = useState<boolean>();
  const [selectedCodexSandboxMode, setSelectedCodexSandboxMode] = useState<CodexSandboxMode>(readingBook ? "read-only" : "full-access");
  const [selectedAgentId, setSelectedAgentId] = useState<ChatModelProvider>("codex");
  const [goalRequest, setGoalRequest] = useState<ChatGoalRequest | undefined>();
  const [goalSubmission, setGoalSubmission] = useState(0);
  const [agentProviders, setAgentProviders] = useState<AgentProviderEnvironment[]>([]);
  const [codexModelPolicy, setCodexModelPolicy] = useState<CodexModelPolicy | null>(null);
  const [imageOcrPolicy, setImageOcrPolicy] = useState<ImageOcrPolicy | null>(null);
  const [designMode, setDesignMode] = useState(false);
  useEffect(() => { setDesignMode(false); }, [selectedProjectId, activeSessionId]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const historyRef = useRef<{ sessionId: string; messages: ChatMessage[]; lastId?: number } | null>(null);
  const [readyTaskHandoff, setReadyTaskHandoff] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [ontologyAttachment, setOntologyAttachment] = useState<OntologyAttachment | null>(null);
  const [databaseOntology, setDatabaseOntology] = useState(false);
  const [ontologyNotice, setOntologyNotice] = useState("");
  const [readingOntology, setReadingOntology] = useState(false);
  const ontologyRequest = useRef<AbortController | null>(null);
  const [chatSkills, setChatSkills] = useState<ChatSkill[]>([]);
  const [skillError, setSkillError] = useState<string | null>(null);
  const [selectedSkills, setSelectedSkills] = useState<ChatSkill[]>([]);
  const [previewSkill, setPreviewSkill] = useState<ChatSkill | null>(null);
  const [skillActiveIndex, setSkillActiveIndex] = useState(0);
  const [skillMenuDismissed, setSkillMenuDismissed] = useState(false);
  const [skillPickerRequested, setSkillPickerRequested] = useState(false);
  const slashMenuDismissedRef = useRef(false);
  useEffect(() => {
    if (embedded) return;
    const controller = new AbortController();
    void getChatSkills(controller.signal).then(setChatSkills).catch((ex) => { if (!controller.signal.aborted) setSkillError(ex.message); });
    return () => controller.abort();
  }, [embedded]);
  const [visualizationType, setVisualizationType] = useState<DiagramType | null>(null);
  const [visualizationCommits, setVisualizationCommits] = useState<SelectedGitCommit[]>([]);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const [openDrawingScope, setOpenDrawingScope] = useState<string | null>(null);
  const [goalActivation, setGoalActivation] = useState(0);
  const [collaborationOpen, setCollaborationOpen] = useState(false);
  useEffect(() => { setCollaborationOpen(false); }, [selectedProjectId, activeSessionId]);
  const [visualizationActivation, setVisualizationActivation] = useState(0);
  const [mobilePicker, setMobilePicker] = useState<"knowledge-scope" | "project" | null>(null);
  const [modelPickerAnchor, setModelPickerAnchor] = useState<HTMLButtonElement | null>(null);
  const [slashProjectCommand, setSlashProjectCommand] = useState<SlashProjectCommand | null>(null);
  const [projectReferenceOptions, setProjectReferenceOptions] = useState<CodeProjectReference[]>([]);
  const [projectReferenceLoading, setProjectReferenceLoading] = useState(false);
  const [pendingProjectReferences, setPendingProjectReferences] = useState<CodeProjectReference[]>([]);
  const [markdownDocumentOptions, setMarkdownDocumentOptions] = useState<CodeProjectMarkdownDocument[]>([]);
  const [markdownDocumentLoading, setMarkdownDocumentLoading] = useState(false);
  const [pendingMarkdownDocuments, setPendingMarkdownDocuments] = useState<CodeProjectMarkdownDocument[]>([]);
  const [activeProjectReferenceIndex, setActiveProjectReferenceIndex] = useState(0);
  const [imageAttachments, setImageAttachments] = useState<ChatImagePreview[]>([]);
  const [documentAttachments, setDocumentAttachments] = useState<ChatFileAttachment[]>([]);
  const [previewingImage, setPreviewingImage] = useState<ChatImagePreview | null>(null);
  const [requestedDocumentAttachment, setRequestedDocumentAttachment] = useState<ChatFileAttachment | null>(null);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [inspectorRequestToken, setInspectorRequestToken] = useState(0);
  const [requestedInspectorTab, setRequestedInspectorTab] = useState<InspectorTab | null>(null);
  const [requestedMarkdownDocument, setRequestedMarkdownDocument] = useState<CodeProjectMarkdownDocument | null>(null);
  const [requestedKnowledgeChapter, setRequestedKnowledgeChapter] = useState<KnowledgeChapterReference | null>(null);
  const [markdownDocumentsRefreshToken, setMarkdownDocumentsRefreshToken] = useState(0);
  const [fileReference, setFileReference] = useState<ChatCodeFileReference | null>(null);
  const [bottomRequest, setBottomRequest] = useState(0);
  const [olderQuestions, setOlderQuestions] = useState<Question[]>([]);
  const retryHistory = useRef<(id: string) => void>(() => {});
  const retryRequest = useRef<AbortController | null>(null);

  const contextPickerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeComposerRef = useRef<HTMLDivElement | null>(null);
  const [composerCursor, setComposerCursor] = useState(0);
  const pendingSessionIdRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  const wasSendingRef = useRef(false);
  const attachmentPreviewUrlsRef = useRef(new Set<string>());
  const { streams, startStream, observeDelivery, cancelStream, retryStream, dismissFailedStream, markSessionViewed, clearFinishedStreams, activateCodexRuntime } = useChatStreams();

  useEffect(() => {
    if (embedded && embeddedProjectId !== undefined) setSelectedProjectId(embeddedProjectId ?? null);
  }, [embedded, embeddedProjectId]);

  useEffect(() => {
    setDebugTraceEnabled(sessionStorage.getItem(chatDebugStorageKey(activeSessionId)) === "1");
  }, [activeSessionId]);

  const llmModels = useMemo(() => resolveLlmModels(catalog), [catalog]);
  const knowledgeScopeItems = useMemo(() => knowledgeResourceNodes
    .filter(isChatKnowledgeScopeNode)
    .map((node) => ({ id: node.uri, label: node.name, description: node.uri })), [knowledgeResourceNodes]);
  const selectedKnowledgeScopes = knowledgeScopeItems.filter((item) => selectedKnowledgeScopeUris.includes(item.id));
  const scopedKnowledgeChapters = useMemo(() => scopedKnowledgeChapterReferences(knowledgeResourceNodes, selectedKnowledgeScopeUris), [knowledgeResourceNodes, selectedKnowledgeScopeUris]);
  useEffect(() => {
    if (knowledgeResourceNodes.length > 0) {
      const available = new Set(knowledgeScopeItems.map((item) => item.id));
      setSelectedKnowledgeScopeUris(current => current.filter(uri => available.has(uri)));
    }
  }, [knowledgeResourceNodes.length, knowledgeScopeItems]);
  // 嵌入式场景由宿主页面统一选择项目，发送时不能依赖异步状态同步。
  const effectiveProjectId = embedded && embeddedProjectLocked ? embeddedProjectId ?? null : selectedProjectId;
  const drawingScope = JSON.stringify([effectiveProjectId, requestedSessionId, requestedNewSessionKey, activeSessionId]);
  // The first send updates local session state before the matching URL arrives.
  // Keep the following capture alive across that URL update.
  const readingScope = JSON.stringify([effectiveProjectId, requestedSessionId ?? activeSessionId ?? requestedNewSessionKey]);
  const currentDrawingScope = useRef(drawingScope);
  currentDrawingScope.current = drawingScope;
  useEffect(() => setOpenDrawingScope((current) => current === drawingScope ? current : null), [drawingScope]);
  const selectedProject = codeProjects.find((project) => project.id === effectiveProjectId) ?? null;
  const activeVisualizationCommits = visualizationCommits.filter((commit) => commit.project_id === effectiveProjectId);
  const canSubmitComposer = !uploadingImages && !uploadingFiles && Boolean(input.trim() || imageAttachments.length || documentAttachments.length
    || pendingMarkdownDocuments.length || pendingProjectReferences.length || (visualizationType && activeVisualizationCommits.length));
  useEffect(() => { setVisualizationCommits([]); }, [effectiveProjectId, requestedSessionId]);
  useEffect(() => { if (requestedSessionId && requestedSessionId === pendingSessionIdRef.current) return; setSelectedSkills([]); setComposerMenuAnchor(null); setPreviewSkill(null); setSkillMenuDismissed(false); setSkillPickerRequested(false); setSlashProjectCommand(null); }, [effectiveProjectId, requestedSessionId, requestedNewSessionKey]);
  const skillOptions = filterChatSkills(chatSkills, slashProjectCommand?.query ?? "");
  const goalQuery = (slashProjectCommand?.query ?? "").toLocaleLowerCase();
  const ontologyCommand = embedded ? null : ONTOLOGY_COMMAND.exec(input);
  const ontologyCommandPrefix = !embedded && isOntologyCommandPrefix(input);
  const showOntologyCommand = ontologyCommandPrefix && !skillMenuDismissed;
  const showGoalOption = !goalQuery || "goal".includes(goalQuery) || "目标".includes(goalQuery);
  const skillOptionCount = skillOptions.length + (showGoalOption ? 1 : 0);
  const skillMenuOpen = !embedded && !ontologyCommand && !ontologyCommandPrefix && (skillPickerRequested || (!skillMenuDismissed && slashProjectCommand?.kind === "projects" && slashProjectCommand.start === 0));
  function dismissSkillMenu() {
    slashMenuDismissedRef.current = true;
    setSkillPickerRequested(false); setSkillMenuDismissed(true); setSlashProjectCommand(null);
  }
  function selectOntologyCommand() {
    if (effectiveProjectId === null) {
      setError(`请先选择项目，再使用 ${ONTOLOGY_COMMAND_NAME} 附带本体数据库。`);
      return;
    }
    setInput("");
    setDatabaseOntology(true);
    setOntologyNotice("");
    setError(null);
    dismissSkillMenu();
    focusComposerAt(0);
  }
  function openSkillPicker(button: HTMLButtonElement) {
    activeComposerRef.current = Array.from(button.closest("form")?.querySelectorAll<HTMLDivElement>("[contenteditable=true]") ?? [])
      .find(element => element.getClientRects().length > 0) ?? activeComposerRef.current;
    slashMenuDismissedRef.current = false;
    setSkillPickerRequested(true); setSkillMenuDismissed(false);
  }
  function openComposerMenu(button: HTMLButtonElement) {
    activeComposerRef.current = Array.from(button.closest("form")?.querySelectorAll<HTMLDivElement>("[contenteditable=true]") ?? []).find(element => element.getClientRects().length > 0) ?? activeComposerRef.current;
    dismissSkillMenu();
    setOpenContextPicker(null);
    setComposerMenuAnchor(current => current === button ? null : button);
  }
  function selectGoalCommand() {
    if (goalDisabledReason) return;
    const next = slashProjectCommand ? input.replace(/^\/[^\s]*[ \t]?/, "") : input;
    setInput(next); dismissSkillMenu(); setGoalActivation(value => value + 1);
  }
  function openSkillProjectSearch() {
    slashMenuDismissedRef.current = false;
    setSkillPickerRequested(false); setSkillMenuDismissed(true);
    if (!slashProjectCommand) {
      setInput(`/ ${input}`);
      setSlashProjectCommand({ start: 0, end: 1, query: "", kind: "projects" });
      focusComposerAt(1);
    }
  }
  function selectChatSkill(skill: ChatSkill, keepOpen = false) {
    const next = slashProjectCommand ? input.replace(/^\/[^\s]*[ \t]?/, "") : input;
    setSelectedSkills(current => current.some(item => item.id === skill.id)
      ? keepOpen ? current.filter(item => item.id !== skill.id) : current
      : [...current, skill]);
    setVisualizationType(null); setVisualizationCommits([]);
    slashMenuDismissedRef.current = true;
    setSkillPickerRequested(keepOpen);
    setInput(next); setSlashProjectCommand(null); setSkillMenuDismissed(true);
    if (!keepOpen) focusComposerAt(0);
  }
  const selectedCodeRepositoryNames = selectedProject?.repositories.map((repository) => repository.name) ?? [];
  const codexModels = codexModelPolicy?.models.filter((model) => codexModelPolicy.allowed_model_ids.includes(model.id)) ?? [];
  const currentCodexModel = codexModels.find((model) => model.id === selectedCodexModelId) ?? codexModels[0] ?? null;
  const canUseCodexFast = selectedAgentId === "codex" && currentCodexModel?.is_builtin === true && !currentCodexModel.profile_name;
  const goalDisabledReason = !effectiveProjectId ? "先选择项目后可使用目标模式" : selectedAgentId !== "codex" ? "选择 Codex 本地后可使用" : !currentCodexModel ? "正在读取可用的 Codex 模型" : currentCodexModel.profile_name ? "当前 exec 模型不支持目标模式" : undefined;
  const imageInput = selectedAgentId === "codex" ? (currentCodexModel?.image_input ?? "none") : "none";
  const canAttachImages = imageInput === "native" && imageOcrPolicy?.native_image_input_enabled === true;
  const imageInputError = `图片上传未开启：${currentCodexModel?.name || "当前模型"}。${imageInput === "native" ? "请在模型图片设置中开启“允许聊天上传图片”并保存。" : "请在该模型卡片勾选“支持图片上传（原图）”并保存。"}`;
  useEffect(() => {
    if (canAttachImages) setError((current) => current?.startsWith("图片上传未开启：") ? null : current);
  }, [canAttachImages]);
  const codexReasoningEfforts = useMemo(() => {
    if (!currentCodexModel?.supports_reasoning_effort) return [];
    const policyEfforts = codexModelPolicy?.allowed_reasoning_efforts ?? [];
    const modelEfforts = currentCodexModel.reasoning_efforts ?? [];
    return modelEfforts.length > 0 ? policyEfforts.filter((effort) => modelEfforts.includes(effort)) : policyEfforts;
  }, [codexModelPolicy?.allowed_reasoning_efforts, currentCodexModel]);
  const selectedAgentProvider = agentProviders.find((provider) => provider.id === selectedAgentId) ?? null;
  const codexProvider = agentProviders.find(provider => provider.id === "codex");
  const modelGroups: ChatModelGroup[] = [
    {
      id: "codex", label: "Codex 本地",
      models: codexModels.map(model => ({ id: model.id, label: model.name, description: model.description })),
      fixedModelId: codexModelPolicy?.allow_chat_model_override === false ? codexModelPolicy.default_model_id : undefined,
      unavailable: agentProviders.length > 0 && !codexProvider?.chat_supported ? codexProvider?.message || "当前 Codex 环境不可用。" : undefined,
    },
    {
      id: "", label: "云端模型",
      models: [{ id: "", label: "默认云端模型" }, ...llmModels.map(model => ({ id: model.id, label: model.name || model.model, description: model.model }))],
    },
  ];
  const activeModelId = selectedAgentId === "codex" ? currentCodexModel?.id ?? "" : selectedAgentId === "" ? selectedModelId : "";
  const activeModelGroup = modelGroups.find(group => group.id === selectedAgentId);
  const modelPickerButton = <ChatModelPickerButton
    provider={selectedAgentId}
    label={activeModelGroup?.models.find(model => model.id === activeModelId)?.label ?? activeModelGroup?.label ?? "选择模型"}
    effort={selectedAgentId === "codex" && codexReasoningEfforts.includes(selectedCodexReasoningEffort) ? codexReasoningEffortLabel(selectedCodexReasoningEffort) : undefined}
    fast={canUseCodexFast && codexFastMode}
    open={Boolean(modelPickerAnchor)}
    onOpen={button => { setOpenContextPicker(null); setModelPickerAnchor(button); }}
  />;
  const sessionStreams = useMemo(() => Object.values(streams).filter((stream) => stream.sessionId === activeSessionId), [activeSessionId, streams]);
  const projections = useMemo(() => new WeakMap<ChatStreamEvent, StreamProjection>(), [t]);
  const questions = useMemo(() => {
    const all = new Map(olderQuestions.map(question => [question.id, question]));
    const local: Question[] = [];
    for (const message of messages) {
      if (message.role !== "user") continue;
      if (message.historyId) all.set(message.id, message);
      else local.push(message);
    }
    return [...all.values()].sort((a, b) => Number(a.id) - Number(b.id)).concat(local);
  }, [messages, olderQuestions]);

  const loadPage = useCallback(async (page: HistoryPage, signal: AbortSignal) => {
    if (!activeSessionId) throw new Error("会话不存在");
    const session = await getSession(activeSessionId, { ...page, limit: historyPageSize, signal });
    const current = historyRef.current;
    if (signal.aborted || !current || current.sessionId !== session.id) return;
    const incoming = toHistoryMessages(session);
    if (!incoming.length || ("fromMessageId" in page && page.exact && incoming[0].historyId !== page.fromMessageId))
      throw new Error("未找到历史记录");
    current.messages = mergePage(current.messages, incoming);
    setMessages(items => mergePage(items, incoming));
  }, [activeSessionId]);

  // Keep the measured list and inspector inputs stable while the current answer grows.
  const live = sessionStreams.length === 1 && sessionStreams[0].status === "streaming" && !sessionStreams[0].deliveryState
    ? sessionStreams[0] : undefined;
  const liveId = live && `stream:${live.id}`;
  const stableRows = useMemo(() => {
    if (!liveId || messages.some(row => row.id === liveId)) return messages;
    return messages.concat({ id: liveId, role: "assistant", content: "", status: "streaming" });
  }, [messages, liveId]);
  const displayMessages = useMemo(() => liveId ? stableRows : mergeStreamMessages(messages, sessionStreams, t, projections),
    [liveId, stableRows, messages, sessionStreams, t, projections]);
  const liveAnswer = useMemo(() => live ? mergeStreamMessages([], [live], t, projections)[0] : null, [live, t, projections]);
  const prototypeMessages = useMemo(() => displayMessages.filter(row => row.role === "assistant" &&
    row.status !== "streaming" && row.status !== "error" && row.status !== "stopped"), [displayMessages]);
  const sending = sessionStreams.some((stream) => stream.status === "streaming" && !stream.deliveryState);
  const supportsPromptSuggestions = !readingBook && !embedded && selectedAgentId === "codex" && !currentCodexModel?.profile_name;
  const promptSuggestions = useChatPromptSuggestion({
    sessionId: activeSessionId,
    projectId: effectiveProjectId,
    scope: JSON.stringify([activeSessionId ?? requestedNewSessionKey, effectiveProjectId, selectedAgentId, currentCodexModel?.id]),
    supported: supportsPromptSuggestions,
    blocked: Boolean(input || goalRequest || selectedSkills.length || visualizationType || designMode || ontologyAttachment ||
      databaseOntology || imageAttachments.length || documentAttachments.length || uploadingImages || uploadingFiles ||
      skillMenuOpen || slashProjectCommand || collaborationOpen || openDrawingScope),
    busy: sending,
  });
  const watchedCommandId = observedCanvasDelivery?.command_id;
  const watchedSessionId = observedCanvasDelivery?.session_id;
  const watchedAgent = observedCanvasDelivery?.agent;
  useEffect(() => {
    if (!watchedCommandId || !watchedSessionId || watchedSessionId !== activeSessionId) return;
    try { observeDelivery({ command_id: watchedCommandId, session_id: watchedSessionId, agent: watchedAgent }); }
    catch (error) { setError(error instanceof Error ? error.message : "暂时无法接收任务进度。"); }
  }, [activeSessionId, observeDelivery, watchedAgent, watchedCommandId, watchedSessionId]);
  const [deliveryIntent, setDeliveryIntent] = useState<"queue" | "steer" | "auto">("queue");
  useEffect(() => setDeliveryIntent("queue"), [activeSessionId]);
  const canFollowUp = !embedded && !goalRequest && !sessionStreams.some(stream => stream.status === "streaming" && stream.goalMode);
  const latestSessionStream = sessionStreams.reduce<ChatStreamRecord | undefined>((latest, stream) => !latest || stream.startedAt >= latest.startedAt ? stream : latest, undefined);
  const prototypeReferenceOptions = useMemo(
    () => embeddedPrototypeFiles.filter((file) => file.name.toLocaleLowerCase().includes((slashProjectCommand?.query ?? "").toLocaleLowerCase())),
    [embeddedPrototypeFiles, slashProjectCommand?.query],
  );

  useEffect(() => {
    if (!sending && wasSendingRef.current) setMarkdownDocumentsRefreshToken((current) => current + 1);
    wasSendingRef.current = sending;
  }, [sending]);

  useEffect(() => {
    void loadBootstrap();
  }, []);

  useEffect(() => {
    void getAgentProviderEnvironments()
      .then(setAgentProviders)
      .catch(() => setAgentProviders([]));
  }, []);

  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const requestGeneration = ++generation;
      void Promise.all([getCodexModelPolicy(), getImageOcrPolicy()])
        .then(([policy, imagePolicy]) => {
          if (!active || requestGeneration !== generation) return;
          setCodexModelPolicy(policy);
          setImageOcrPolicy(imagePolicy);
          setSelectedCodexModelId((current) => policy.allow_chat_model_override && policy.allowed_model_ids.includes(current) ? current : policy.default_model_id);
          setSelectedCodexReasoningEffort(current => policy.allow_chat_reasoning_effort_override !== false && current ? current : policy.default_reasoning_effort);
        })
        .catch(() => {
          if (!active || requestGeneration !== generation) return;
          setCodexModelPolicy(null);
          setImageOcrPolicy(null);
        });
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(CODEX_POLICY_CHANGED_EVENT, refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      generation++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(CODEX_POLICY_CHANGED_EVENT, refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  useEffect(() => {
    if (!embedded || !embeddedCodexModelId) return;
    setSelectedAgentId("codex");
    setSelectedCodexModelId(embeddedCodexModelId);
  }, [embedded, embeddedCodexModelId]);

  useEffect(() => {
    if (selectedAgentId !== "codex" || codexReasoningEfforts.length === 0 || codexReasoningEfforts.includes(selectedCodexReasoningEffort)) return;
    setSelectedCodexReasoningEffort(codexReasoningEfforts.includes(codexModelPolicy?.default_reasoning_effort ?? "") ? codexModelPolicy!.default_reasoning_effort : codexReasoningEfforts[0]);
  }, [codexModelPolicy?.default_reasoning_effort, codexReasoningEfforts, selectedAgentId, selectedCodexReasoningEffort]);

  useEffect(() => {
    if (readingBook || agentProviders.length === 0 || !selectedAgentId) return;
    const selected = agentProviders.find((provider) => provider.id === selectedAgentId);
    if (selected?.chat_supported) return;
    setSelectedAgentId(agentProviders.find((provider) => provider.id === "codex" && provider.chat_supported) ? "codex" : "");
  }, [agentProviders, selectedAgentId]);

  useEffect(() => {
    if (selectedAgentId === "codex" && effectiveProjectId) activateCodexRuntime(effectiveProjectId, selectedCodexModelId || undefined, currentCodexModel?.supports_reasoning_effort ? selectedCodexReasoningEffort || undefined : undefined, selectedCodexSandboxMode);
  }, [activateCodexRuntime, currentCodexModel?.supports_reasoning_effort, effectiveProjectId, selectedAgentId, selectedCodexModelId, selectedCodexReasoningEffort, selectedCodexSandboxMode]);

  useEffect(() => {
    if (!requestedSessionId) setSelectedProjectId(requestedProjectId);
  }, [requestedNewSessionKey, requestedProjectId, requestedSessionId]);

  useEffect(() => {
    if (requestedSessionId || !requestedTemplateHandoff) return;
    let cancelled = false;
    const apply = (pending: { content?: string; project_id?: number | null; image_attachments?: ChatImageAttachment[]; image_warning?: string }) => {
      if (cancelled) return;
      if (typeof pending.content === "string" && pending.content.trim()) setInput(pending.content);
      if (typeof pending.project_id === "number") setSelectedProjectId(pending.project_id);
      if (Array.isArray(pending.image_attachments)) setImageAttachments(pending.image_attachments.slice(0, 4).filter((attachment) => typeof attachment?.id === "string").map((attachment) => ({ ...attachment, previewUrl: chatImagePreviewUrl(attachment.id) })));
      if (pending.image_warning) setError(pending.image_warning);
      if (sessionStorage.getItem("aiagent:process-task-handoff") === requestedTemplateHandoff) setReadyTaskHandoff(requestedTemplateHandoff);
    };
    void getProjectTaskChatHandoff(requestedTemplateHandoff).then(apply).catch(() => {
      const raw = sessionStorage.getItem("aiagent:pending-template-turn");
      if (!raw) { if (!cancelled) setError("工作项聊天交接已过期，请返回任务列表重新点击处理。"); return; }
      try {
        const pending = JSON.parse(raw) as { handoff_id?: string; content?: string; project_id?: number | null; image_attachments?: ChatImageAttachment[]; image_warning?: string };
        if (pending.handoff_id === requestedTemplateHandoff) apply(pending);
      } finally {
        sessionStorage.removeItem("aiagent:pending-template-turn");
      }
    });
    return () => { cancelled = true; };
  }, [requestedSessionId, requestedTemplateHandoff]);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    const controller = new AbortController();
    setOlderQuestions([]);
    if (!requestedSessionId) {
      if (readingBook) { setPreviewingImage(null); setRightPanelOpen(false); }
      pendingSessionIdRef.current = null;
      historyRef.current = null;
      setActiveSessionId(null);
      const defaultKnowledgeBase = knowledgeBases.find((kb) => kb.is_default);
      setSelectedKbNames(defaultKnowledgeBase ? [defaultKnowledgeBase.name] : []);
      setSelectedKnowledgeScopeUris([]);
      setMessages([]);
      const draft = readingDraft.current?.key === requestedNewSessionKey ? readingDraft.current : null;
      readingDraft.current = null;
      setInput(draft?.input ?? "");
      setVisualizationType(null);
      setImageAttachments(draft?.images ?? []);
      setDocumentAttachments([]);
      setPendingMarkdownDocuments([]);
      setPendingProjectReferences([]);
      setError(null);
      if (performanceDraftId) {
        const draft = performanceDrafts?.read(performanceDraftId);
        if (draft) {
          setInput(draft.message);
          if (draft.attachment) {
            setSelectedAgentId("codex");
            setDocumentAttachments([draft.attachment]);
          }
        } else {
          setError("性能报告草稿已失效，请从性能监测重新打开。");
        }
      }
      return;
    }
    if (requestedSessionId === pendingSessionIdRef.current) {
      pendingSessionIdRef.current = null;
      return;
    }
    setVisualizationType(null);
    if (readingBook) {
      setInput(""); setImageAttachments([]); setMessages([]); setError(null);
      historyRef.current = null; setPreviewingImage(null); setRightPanelOpen(false);
      setActiveSessionId(requestedSessionId);
      setSelectedProjectId(null);
    }
    // Skip an entry that was already abandoned during mount or a rapid route change.
    const start = window.setTimeout(() => void getSession(requestedSessionId, { limit: historyPageSize, signal: controller.signal })
      .then((session) => {
        if (controller.signal.aborted) return;
        const draft = session.messages.length === 0 ? sessionDraft(session.preferences) : null;
        if (session.previous_message_id && session.messages.length) {
          void getQuestionIndex(session.id, session.messages[0].id, controller.signal).then(index => {
            if (!controller.signal.aborted) setOlderQuestions(index.map(q => ({ id: String(q.id), content: q.preview })));
          }).catch(() => { /* Loaded questions remain navigable when the preview index is unavailable. */ });
        }
        setActiveSessionId(session.id);
        const savedKnowledgeBases = Array.isArray(session.preferences.knowledge_base_names)
          ? session.preferences.knowledge_base_names.filter((name): name is string => typeof name === "string")
          : [];
        setSelectedKbNames(savedKnowledgeBases);
        const savedScopes = Array.isArray(session.preferences.knowledge_scope_uris)
          ? session.preferences.knowledge_scope_uris.filter((uri): uri is string => typeof uri === "string")
          : typeof session.preferences.knowledge_scope_uri === "string" ? [session.preferences.knowledge_scope_uri] : [];
        setSelectedKnowledgeScopeUris(savedScopes);
        setSelectedProjectId(session.project_id ?? null);
        const persisted = toHistoryMessages(session);
        historyRef.current = { sessionId: session.id, messages: persisted, lastId: session.messages.at(-1)?.id };
        setMessages(persisted);
        setInput(draft?.content ?? "");
        setImageAttachments(draft?.imageAttachments.map((attachment) => ({ ...attachment, previewUrl: chatImagePreviewUrl(attachment.id) })) ?? []);
        setDocumentAttachments([]);
        if (draft?.imageWarning) setError(draft.imageWarning);
        clearFinishedStreams(session.id);
      })
      .catch((ex) => {
        if (!controller.signal.aborted) setError(ex instanceof Error ? ex.message : t("chat.errorLoadKnowledge"));
      }), 0);
    return () => { window.clearTimeout(start); controller.abort(); };
  }, [clearFinishedStreams, performanceDraftId, performanceDrafts, requestedNewSessionKey, requestedSessionId, t]);

  useEffect(() => {
    let timer: number | undefined;
    let refresh: AbortController | undefined;
    let completedSession: string | undefined;
    const refreshSessionHistory = (event: Event) => {
      const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
      if (!sessionId || sessionId !== activeSessionIdRef.current) return;
      const completion = event.type === "aiagent:chat-stream-complete";
      if (completion) completedSession = sessionId;
      refresh?.abort();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const controller = new AbortController();
        refresh = controller;
        const previous = historyRef.current?.sessionId === sessionId ? historyRef.current : null;
        const afterMessageId = previous?.lastId;
        void getSession(sessionId, { afterMessageId, limit: afterMessageId ? undefined : historyPageSize, signal: controller.signal })
          .then((session) => {
            if (controller.signal.aborted || sessionId !== session.id || activeSessionIdRef.current !== sessionId) return;
            const incoming = toHistoryMessages(session);
            const isIncremental = !!previous && afterMessageId !== undefined && session.messages_after_id === afterMessageId;
            const persisted = isIncremental && historyRef.current?.sessionId === sessionId
              ? mergePage(historyRef.current.messages, incoming) : incoming;
            historyRef.current = { sessionId, messages: persisted, lastId: session.messages.at(-1)?.id ?? (isIncremental ? afterMessageId : undefined) };
            setSelectedProjectId(session.project_id ?? null);
            setMessages(persisted);
            if (completedSession === sessionId) {
              completedSession = undefined;
              clearFinishedStreams(session.id);
            }
          })
          .catch(() => {
            // The live stream remains visible; the next session entry retries history loading.
          });
      }, completion ? 300 : 0);
    };
    window.addEventListener("aiagent:chat-stream-complete", refreshSessionHistory);
    window.addEventListener("aiagent:chat-history-ready", refreshSessionHistory);
    return () => {
      refresh?.abort();
      window.clearTimeout(timer);
      window.removeEventListener("aiagent:chat-stream-complete", refreshSessionHistory);
      window.removeEventListener("aiagent:chat-history-ready", refreshSessionHistory);
    };
  }, [clearFinishedStreams]);

  useEffect(() => () => retryRequest.current?.abort(), [activeSessionId]);

  useEffect(() => {
    // KnowledgeScopePicker owns its trigger/panel boundary and draft cancellation.
    if (openContextPicker !== "project") return;
    const closeWhenOutside = (event: PointerEvent) => {
      if (contextPickerRef.current && !contextPickerRef.current.contains(event.target as Node)) {
        setOpenContextPicker(null);
      }
    };
    document.addEventListener("pointerdown", closeWhenOutside);
    return () => document.removeEventListener("pointerdown", closeWhenOutside);
  }, [openContextPicker]);

  useEffect(() => {
    if (!slashProjectCommand) {
      setProjectReferenceOptions([]);
      setProjectReferenceLoading(false);
      setMarkdownDocumentOptions([]);
      setMarkdownDocumentLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (slashProjectCommand.kind === "prototypes") {
        setProjectReferenceOptions([]);
        setProjectReferenceLoading(false);
        setMarkdownDocumentOptions([]);
        setMarkdownDocumentLoading(false);
        setActiveProjectReferenceIndex(0);
        return;
      }
      if (slashProjectCommand.kind === "documents") {
        if (!selectedProjectId) {
          setMarkdownDocumentOptions([]);
          setMarkdownDocumentLoading(false);
          return;
        }
        setMarkdownDocumentLoading(true);
        void getProjectMarkdownDocuments(selectedProjectId, slashProjectCommand.query)
          .then((items) => {
            if (cancelled) return;
            setMarkdownDocumentOptions([...items].sort((left, right) => markdownDocumentUpdatedAt(right) - markdownDocumentUpdatedAt(left)));
            setActiveProjectReferenceIndex(0);
          })
          .catch(() => {
            if (!cancelled) setMarkdownDocumentOptions([]);
          })
          .finally(() => {
            if (!cancelled) setMarkdownDocumentLoading(false);
          });
        return;
      }
      setProjectReferenceLoading(true);
      void getChatProjectReferences(slashProjectCommand.query, selectedProjectId)
        .then((items) => {
          if (cancelled) return;
          setProjectReferenceOptions(items);
          setActiveProjectReferenceIndex(0);
        })
        .catch(() => {
          if (!cancelled) setProjectReferenceOptions([]);
        })
        .finally(() => {
          if (!cancelled) setProjectReferenceLoading(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selectedProjectId, slashProjectCommand?.kind, slashProjectCommand?.query]);

  useEffect(() => () => attachmentPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url)), []);
  useEffect(() => {
    if (!activeSessionId) return;
    markSessionViewed(activeSessionId);
  }, [activeSessionId, markSessionViewed, sessionStreams]);

  async function loadBootstrap() {
    setLoading(true);
    setError(null);
    try {
      const [kbRows, projectRows, settings] = await Promise.all([readingBook ? [] : getKnowledgeBases(), getCodeProjects(), getSettings()]);
      setKnowledgeBases(kbRows);
      if (!readingBook) void getKnowledgeResourceTree().then(setKnowledgeResourceNodes).catch(() => setKnowledgeResourceNodes([]));
      if (!requestedSessionId) setSelectedKbNames((current) => {
        if (current.length > 0) return current;
        const defaultKnowledgeBase = kbRows.find((kb) => kb.is_default);
        return defaultKnowledgeBase ? [defaultKnowledgeBase.name] : [];
      });
      setCodeProjects(projectRows);
      setSelectedAgentId(readingBook || (embedded && embeddedCodexModelId) ? "codex" : settings.ui.preferred_agent === "none" ? "" : "codex");
      setSelectedProjectId((current) => current ?? requestedProjectId ?? null);
      setCatalog(settings.catalog);

      const active = activeModel(settings.catalog, "llm");
      setSelectedModelId((current) => current || active?.id || "");
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("chat.errorLoadKnowledge"));
    } finally {
      setLoading(false);
    }
  }

  function changeProject(projectId: number | null) {
    if (embeddedProjectLocked || projectId === selectedProjectId) return;
    if (activeSessionId || requestedSessionId) {
      const name = codeProjects.find((project) => project.id === projectId)?.display_name ?? "不绑定项目";
      if (!window.confirm(
        readingBook ? `切换到“${name}”将新建本书会话，保留当前草稿和截图供你检查。旧会话记录不会自动带入。是否继续？` :
        `切换到“${name}”将打开新聊天。当前会话及其项目归属会保留，未发送的草稿和附件不会带入新聊天。是否继续？`,
      )) return;
      setOpenContextPicker(null);
      setMobilePicker(null);
      const params = new URLSearchParams({ new: createClientId() });
      if (projectId !== null) params.set("project", String(projectId));
      if (readingBook) {
        params.set("book", readingBook.id);
        readingDraft.current = { key: params.get("new")!, input, images: imageAttachments };
      }
      router.push(`${readingBook ? "/reading" : "/chat"}?${params.toString()}`);
      return;
    }
    setSelectedProjectId(projectId);
    setOpenContextPicker(null);
    setMobilePicker(null);
  }

  function openDiagnostics() {
    if (!activeSessionId) return;
    setDiagnosticDialogOpen(true);
    setStoredDiagnostics([]);
    setAgentRuns([]);
    setDiagnosticsLoading(true);
    void Promise.all([getSessionDiagnostics(activeSessionId), listAgentRuns(activeSessionId)])
      .then(([traces, runs]) => { setStoredDiagnostics(traces); setAgentRuns(runs); })
      .catch((ex) => setError(ex instanceof Error ? ex.message : "诊断日志读取失败。"))
      .finally(() => setDiagnosticsLoading(false));
  }

  function syncSlashProjectCommand(value: string, cursor: number) {
    const command = slashMenuDismissedRef.current || (!embedded && (ONTOLOGY_COMMAND.test(value) || isOntologyCommandPrefix(value)))
      ? null : findSlashProjectCommand(value, cursor, embedded && embeddedPrototypeFiles.length > 0);
    setSlashProjectCommand(command);
    if (command) setActiveProjectReferenceIndex(0);
  }

  function handleComposerChange(value: string, cursor: number) {
    if (value) promptSuggestions.dismiss();
    slashMenuDismissedRef.current = false;
    setSkillMenuDismissed(false); setSkillActiveIndex(0);
    setInput(value);
    setComposerCursor(cursor);
    setPendingMarkdownDocuments((current) => current.filter((document) => extractMarkdownDocumentReferences(value).some((reference) => markdownDocumentKey(document) === `${reference.repository_name}\u0000${reference.path}`)));
    setPendingProjectReferences((current) => current.filter((project) => extractProjectReferenceIds(value).includes(project.id)));
    syncSlashProjectCommand(value, cursor);
  }

  function handleComposerFocus(element: HTMLDivElement, cursor: number) {
    activeComposerRef.current = element;
    setComposerCursor(cursor);
    setComposerExpanded(true);
    syncSlashProjectCommand(input, cursor);
  }

  function handleComposerCursorChange(cursor: number) {
    setComposerCursor(cursor);
    syncSlashProjectCommand(input, cursor);
  }

  function handleComposerKeyDown(event: React.KeyboardEvent<HTMLDivElement>, cursor: number) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (showOntologyCommand && event.key === "Escape") { event.preventDefault(); dismissSkillMenu(); return; }
    if (showOntologyCommand && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
      event.preventDefault();
      selectOntologyCommand();
      return;
    }
    if (skillMenuOpen) {
      if (event.key === "Escape") { event.preventDefault(); dismissSkillMenu(); return; }
      if (skillOptionCount && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault(); setSkillActiveIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + skillOptionCount) % skillOptionCount); return;
      }
      if (skillOptionCount && (event.key === "Enter" || event.key === "Tab")) {
        event.preventDefault();
        if (showGoalOption && skillActiveIndex === 0) selectGoalCommand();
        else { const skill = skillOptions[skillActiveIndex - (showGoalOption ? 1 : 0)] ?? skillOptions[0]; if (skill) selectChatSkill(skill); }
        return;
      }
    }
    if (promptSuggestions.suggestion && !skillMenuOpen && !slashProjectCommand) {
      if (event.key === "Escape") { event.preventDefault(); promptSuggestions.dismiss(); return; }
      if ((event.key === "Tab" || event.key === "ArrowRight") && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        acceptPromptSuggestion(event.currentTarget);
        return;
      }
    }
    if (event.key === "Backspace") {
      const removable = inlineReferenceBeforeCursor(input, cursor);
      if (removable) {
        event.preventDefault();
        removeInlineReference(removable.token, removable.start);
        return;
      }
    }
    if (event.nativeEvent.isComposing || !slashProjectCommand) {
      submitChatOnEnter(event);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      slashMenuDismissedRef.current = true;
      setSlashProjectCommand(null);
      return;
    }
    const slashItems = slashProjectCommand.kind === "documents" ? markdownDocumentOptions : slashProjectCommand.kind === "prototypes" ? prototypeReferenceOptions : projectReferenceOptions;
    if (slashItems.length > 0 && event.key === "ArrowDown") {
      event.preventDefault();
      setActiveProjectReferenceIndex((index) => (index + 1) % slashItems.length);
      return;
    }
    if (slashItems.length > 0 && event.key === "ArrowUp") {
      event.preventDefault();
      setActiveProjectReferenceIndex((index) => (index - 1 + slashItems.length) % slashItems.length);
      return;
    }
    if (slashItems.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      if (slashProjectCommand.kind === "documents") {
        const selected = markdownDocumentOptions[activeProjectReferenceIndex] ?? markdownDocumentOptions[0];
        if (selected) insertMarkdownDocumentReference(selected);
      } else if (slashProjectCommand.kind === "prototypes") {
        const selected = prototypeReferenceOptions[activeProjectReferenceIndex] ?? prototypeReferenceOptions[0];
        if (selected) insertPrototypeReference(selected);
      } else {
        const selected = projectReferenceOptions[activeProjectReferenceIndex] ?? projectReferenceOptions[0];
        if (selected) insertProjectReference(selected);
      }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.closest("form")?.requestSubmit();
    }
  }

  function insertProjectReference(project: CodeProjectReference) {
    const command = findSlashProjectCommand(input, composerCursor, embedded && embeddedPrototypeFiles.length > 0) ?? slashProjectCommand;
    if (!command || command.kind !== "projects") return;
    const token = projectReferenceToken(project);
    const next = `${input.slice(0, command.start)}${token}${input.slice(command.end)}`;
    const cursor = command.start + token.length;
    setInput(next);
    setPendingProjectReferences((current) => addProjectReference(current, project));
    setSlashProjectCommand(null);
    focusComposerAt(cursor);
  }

  function openMarkdownDocumentSearch() {
    if (!slashProjectCommand || slashProjectCommand.kind !== "projects") return;
    const command = "/spec ";
    const next = `${input.slice(0, slashProjectCommand.start)}${command}${input.slice(slashProjectCommand.end)}`;
    const cursor = slashProjectCommand.start + command.length;
    setInput(next);
    setSlashProjectCommand({
      start: slashProjectCommand.start,
      end: cursor,
      query: "",
      kind: "documents",
    });
    setActiveProjectReferenceIndex(0);
    focusComposerAt(cursor);
  }

  function insertMarkdownDocumentReference(document: CodeProjectMarkdownDocument) {
    const command = findSlashProjectCommand(input, composerCursor, embedded && embeddedPrototypeFiles.length > 0) ?? slashProjectCommand;
    if (!command || command.kind !== "documents") return;
    const token = markdownDocumentReferenceToken(document);
    const next = `${input.slice(0, command.start)}${token}${input.slice(command.end)}`;
    const cursor = command.start + token.length;
    setInput(next);
    setPendingMarkdownDocuments((current) => addMarkdownDocumentReference(current, document));
    setSlashProjectCommand(null);
    focusComposerAt(cursor);
  }

  function insertPrototypeReference(file: EmbeddedPrototypeFile) {
    const command = findSlashProjectCommand(input, composerCursor, embedded && embeddedPrototypeFiles.length > 0) ?? slashProjectCommand;
    if (!command || command.kind !== "prototypes") return;
    const token = prototypeReferenceToken(file);
    const next = `${input.slice(0, command.start)}${token}${input.slice(command.end)}`;
    const cursor = command.start + token.length;
    setInput(next);
    onEmbeddedPrototypeReferenceSelect?.(file.id);
    setSlashProjectCommand(null);
    focusComposerAt(cursor);
  }

  function appendMarkdownDocumentReference(document: CodeProjectMarkdownDocument) {
    const token = markdownDocumentReferenceToken(document);
    const cursor = composerCursor;
    const next = `${input.slice(0, cursor)}${token}${input.slice(cursor)}`;
    setInput(next);
    setPendingMarkdownDocuments((current) => addMarkdownDocumentReference(current, document));
    setComposerExpanded(true);
    focusComposerAt(cursor + token.length);
  }

  function removeInlineReference(token: string, start = input.indexOf(token)) {
    if (start < 0) return;
    const next = `${input.slice(0, start)}${input.slice(start + token.length)}`;
    handleComposerChange(next, start);
    focusComposerAt(start);
  }

  function focusComposerAt(cursor: number) {
    setComposerCursor(cursor);
    requestAnimationFrame(() => {
      const composer = activeComposerRef.current;
      if (!composer) return;
      composer.focus();
      setInlineComposerSelection(composer, cursor);
    });
  }

  function acceptPromptSuggestion(source: HTMLElement) {
    const suggestion = promptSuggestions.suggestion;
    if (!suggestion || input) return;
    const editor = source instanceof HTMLDivElement && source.isContentEditable ? source
      : Array.from(source.closest("form")?.querySelectorAll<HTMLDivElement>("[contenteditable=true]") ?? [])
          .find(element => element.getClientRects().length > 0);
    if (editor) activeComposerRef.current = editor;
    handleComposerChange(suggestion, suggestion.length);
    focusComposerAt(suggestion.length);
  }

  function prefillAgentMarkdownPrompt(prompt: string) {
    setInput(prompt);
    setComposerExpanded(true);
    setSlashProjectCommand(null);
    focusComposerAt(prompt.length);
  }

  useLayoutEffect(() => {
    // Memoized bubbles outlive page inserts. Resolve the clicked ID against the latest rows.
    retryHistory.current = async id => {
      retryRequest.current?.abort();
      const controller = new AbortController();
      retryRequest.current = controller;
      let rows = displayMessages;
      let index = rows.findIndex(row => row.id === id);
      try {
        while (index >= 0) {
          const row = rows[index];
          if (row.previousId && row.previousId !== rows[index - 1]?.historyId && activeSessionId) {
            const page = await getSession(activeSessionId, {
              beforeMessageId: row.historyId, limit: historyPageSize, signal: controller.signal,
            });
            if (controller.signal.aborted || !page.messages.length) return;
            rows = toHistoryMessages(page);
            index = rows.length;
          }
          const question = rows[--index];
          if (question?.role !== "user") continue;
          void sendMessage(question.content, {
            retryAssistantId: id, attachments: question.attachments,
            documentAttachments: question.documentAttachments, markdownDocuments: question.markdownDocuments,
            projectReferences: question.projectReferences, skillInvocations: question.skillInvocations ?? [],
          });
          return;
        }
      } catch (ex) {
        if (!controller.signal.aborted) setError(ex instanceof Error ? ex.message : "原始提问加载失败");
      }
    };
  });

  async function sendMessage(
    query: string,
    options?: {
      retryAssistantId?: string;
      writeProject?: boolean;
      attachments?: ChatImagePreview[];
      documentAttachments?: ChatFileAttachment[];
      markdownDocuments?: CodeProjectMarkdownDocument[];
      projectReferences?: CodeProjectReference[];
      skillInvocations?: ChatSkillReference[];
    },
  ) {
    const typedSkill = !readingBook && !embedded ? skillCommand(query, chatSkills) : undefined;
    const skillsForTurn = options?.retryAssistantId ? options.skillInvocations ?? []
      : typedSkill && !selectedSkills.some(skill => skill.id === typedSkill.id) ? [...selectedSkills, typedSkill] : selectedSkills;
    const attachmentsForTurn = options?.attachments ?? imageAttachments;
    const documentAttachmentsForTurn = options?.documentAttachments ?? documentAttachments;
    const markdownDocumentsForTurn = options?.markdownDocuments ?? pendingMarkdownDocuments;
    const markdownReferences = readingBook ? [] : mergeMarkdownDocumentReferences(extractMarkdownDocumentReferences(query), markdownDocumentsForTurn);
    const projectReferencesForTurn = options?.projectReferences ?? pendingProjectReferences;
    const projectReferenceIds = readingBook ? [] : mergeProjectReferenceIds(extractProjectReferenceIds(query), projectReferencesForTurn);
    if ((!query && attachmentsForTurn.length === 0 && documentAttachmentsForTurn.length === 0 && markdownReferences.length === 0 && projectReferenceIds.length === 0) || (sending && !canFollowUp) || uploadingImages || uploadingFiles) return;
    if (selectedAgentId && selectedAgentProvider && !selectedAgentProvider.chat_supported) {
      setError(`${selectedAgentProvider.name} 已检测到，但当前版本尚未适配聊天接管协议。`);
      return;
    }
    if (!readingBook && selectedAgentId && !effectiveProjectId) {
      setError("本地代理接管需要先选择项目，以便传递项目目录。");
      return;
    }

    if ((attachmentsForTurn.length > 0 || documentAttachmentsForTurn.length > 0) && selectedAgentId !== "codex") {
      setError("附件目前只能发送给 Codex 本地代理。");
      return;
    }
    if (attachmentsForTurn.length > 0 && !canAttachImages) {
      setError(imageInputError);
      return;
    }

    const messageText = query || (markdownReferences.length > 0 ? "请基于已选项目文档回答。" : projectReferenceIds.length > 0 ? "请结合已引用项目回答。" : documentAttachmentsForTurn.length > 0 ? "请分析我附上的文件。" : "请分析我附上的图片。");

    if (goalRequest && selectedAgentId === "codex" && (currentCodexModel?.profile_name ||
      (goalRequest.action === "start" && (!goalRequest.objective?.trim() || goalRequest.token_budget === 0)))) {
      setError("请填写目标与验收标准，并选择支持目标模式的 Codex 模型。");
      return;
    }
    const prototypeReferences = extractPrototypeReferenceIds(query);
    const prototypeContext = embeddedPrototypeFiles
      .filter((file) => prototypeReferences.includes(file.id))
      .map((file) => `\n\n用户通过 / 选择了原型文件“${file.name}.html”。请仅修改这一个文件，并返回完整替换版本：\n${file.html}`)
      .join("");
    const designPrefix = designMode && !goalRequest && !options?.retryAssistantId ? "【设计模式】请设计或调整界面原型，用一个 html 代码块返回完整独立 HTML；使用内联 CSS、语义区域和 data-psd-name 中文名称，便于预览和导出 PSD。不要依赖脚本生成布局。\n\n" : "";
    const outboundMessage = designPrefix + (embeddedMessagePrefix ? `${embeddedMessagePrefix}${prototypeContext}\n\n用户需求：${messageText}` : `${messageText}${prototypeContext}`);
    const sessionId = activeSessionId ?? (readingBook ? newReadingSession(readingBook.id) : createClientId());
    if (!activeSessionId) {
      if (debugTraceEnabled) sessionStorage.setItem(chatDebugStorageKey(sessionId), "1");
      pendingSessionIdRef.current = sessionId;
      setActiveSessionId(sessionId);
      if (!embedded) router.replace(`${readingBook ? "/reading" : "/chat"}?session=${encodeURIComponent(sessionId)}`);
    }

    if (!options?.retryAssistantId) {
      setMessages((items) => [
        ...items,
        {
          id: createClientId(),
          role: "user",
          skillInvocations: skillsForTurn.map(({ id, version }) => ({ id, version })),
          content: `${designPrefix}${messageText}`,
          attachments: attachmentsForTurn,
          documentAttachments: documentAttachmentsForTurn,
          markdownDocuments: markdownDocumentsForTurn,
          projectReferences: projectReferencesForTurn,
        },
      ]);
      setInput("");
      setOntologyAttachment(null);
      setDatabaseOntology(false);
      setSelectedSkills(skillsForTurn.filter((skill): skill is ChatSkill => "multi_turn" in skill && skill.multi_turn === true));
      dismissSkillMenu();
      setSlashProjectCommand(null);
      setComposerExpanded(false);
      setImageAttachments([]);
      setDocumentAttachments([]);
      setPendingMarkdownDocuments([]);
      setPendingProjectReferences([]);
    }

    setError(null);
    if (!options?.retryAssistantId) setBottomRequest(value => value + 1);
    const assistantId = options?.retryAssistantId ?? createClientId();
    const startedAt = Date.now();
    if (options?.retryAssistantId) {
      setMessages((items) =>
        items.map((message) =>
          message.id === assistantId
            ? {
                ...message,
                content: "",
                thinking: "",
                trace: [],
                citations: undefined,
                label: null,
                status: "streaming",
                startedAt,
              }
            : message,
        ),
      );
    } else {
      setMessages((items) => [
        ...items,
        {
          id: assistantId,
          role: "assistant",
          content: "",
          thinking: "",
          trace: [],
          label: null,
          status: "streaming",
          startedAt,
          agent: selectedAgentId || undefined,
        },
      ]);
    }

    try {
      const goalForTurn = selectedAgentId === "codex" && !currentCodexModel?.profile_name ? goalRequest : undefined;
      promptSuggestions.dismiss();
      const streamId = startStream({
        delivery_intent: !embedded && !goalForTurn ? deliveryIntent : undefined,
        prompt_suggestions: supportsPromptSuggestions && promptSuggestions.enabled && !goalForTurn ? true : undefined,
        goal: goalForTurn,
        session_id: sessionId,
        message: outboundMessage,
        skill_invocation: skillsForTurn.length === 1 ? { id: skillsForTurn[0].id, version: skillsForTurn[0].version } : undefined,
        skill_invocations: skillsForTurn.length ? skillsForTurn.map(({ id, version }) => ({ id, version })) : undefined,
        knowledge_base_name: selectedKbNames[0],
        knowledge_base_names: selectedKbNames,
        knowledge_scope_uri: selectedKnowledgeScopeUris[0] || undefined,
        knowledge_scope_uris: selectedKnowledgeScopeUris.length > 0 ? selectedKnowledgeScopeUris : undefined,
        code_repository_names: readingBook ? [] : selectedCodeRepositoryNames,
        code_project_id: effectiveProjectId ?? undefined,
        project_references: projectReferenceIds.map((project_id) => ({
          project_id,
        })),
        markdown_document_references: markdownReferences,
        model_id: selectedAgentId === "codex" ? undefined : selectedModelId || undefined,
        codex_model_id: selectedAgentId === "codex" ? selectedCodexModelId || undefined : undefined,
        codex_reasoning_effort: selectedAgentId === "codex" && currentCodexModel?.supports_reasoning_effort ? selectedCodexReasoningEffort || undefined : undefined,
        codex_fast_mode: canUseCodexFast ? codexFastMode : undefined,
        codex_sandbox_mode: readingBook ? (options?.writeProject && effectiveProjectId ? "workspace-write" : "read-only")
          : selectedAgentId === "codex" ? selectedCodexSandboxMode : undefined,
        top_k: 6,
        mode: "chat",
        agent: selectedAgentId || undefined,
        attachment_ids: attachmentsForTurn.map((attachment) => attachment.id),
        document_attachment_ids: documentAttachmentsForTurn.map((attachment) => attachment.id),
        debug_trace: debugTraceEnabled || undefined,
        trace_id: debugTraceEnabled ? createClientId().replaceAll("-", "") : undefined,
      });
      if (goalForTurn) { setGoalRequest(undefined); setGoalSubmission(value => value + 1); }
      setMessages((items) => {
        const streamMessageId = `stream:${streamId}`;
        return items.some((message) => message.id === streamMessageId) ? items.filter((message) => message.id !== assistantId) : items.map((message) => (message.id === assistantId ? { ...message, id: streamMessageId } : message));
      });
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("chat.errorSearch"));
      setMessages((items) =>
        items.map((message) =>
          message.id === assistantId
            ? {
                ...message,
                content: message.content || t("chat.searchFailed"),
                status: "error",
              }
            : message,
        ),
      );
    }
  }

  useEffect(() => {
    if (!readyTaskHandoff || readyTaskHandoff !== requestedTemplateHandoff || requestedSessionId || loading || !catalog || sending || !input.trim()) return;
    if (selectedAgentId === "codex" && (!codexModelPolicy || !imageOcrPolicy)) return;
    if (sessionStorage.getItem("aiagent:process-task-handoff") !== readyTaskHandoff) return;
    // Consume before sending so rerenders and Strict Mode cannot send the task twice.
    sessionStorage.removeItem("aiagent:process-task-handoff");
    setReadyTaskHandoff(null);
    void sendMessage(input.trim());
  }, [readyTaskHandoff, requestedTemplateHandoff, requestedSessionId, loading, catalog, sending, input, selectedAgentId, codexModelPolicy, imageOcrPolicy, imageAttachments, selectedProjectId]);

  function updateAttachedModel(previous: OntologySummary, next: OntologyModel | null) {
    if (databaseOntology || ontologyCommand) ontologyRequest.current?.abort();
    setOntologyAttachment(attachment => {
      if (!attachment || attachment.projectId !== effectiveProjectId ||
          !attachment.models.some(model => model.id === previous.id)) return attachment;
      const models = attachment.models.flatMap(model => {
        if (model.id !== previous.id) return [model];
        if (!next || model.version !== previous.version) return [];
        const ids = model.ids.filter(id => next.sources?.some(source => source.definition.id === id));
        return ids.length ? [{ ...model, name: next.name, version: next.version, ids }] : [];
      });
      return models.length ? { ...attachment, models, includeDatabasePasswords: false } : null;
    });
  }

  const latestSend = useRef(sendMessage);
  latestSend.current = sendMessage;
  const ontologyDraft = useMemo(
    () => ({ effectiveProjectId, activeSessionId, requestedSessionId, requestedNewSessionKey, input, ontologyAttachment, databaseOntology }),
    [effectiveProjectId, activeSessionId, requestedSessionId, requestedNewSessionKey, input, ontologyAttachment, databaseOntology],
  );
  const currentOntologyDraft = useRef(ontologyDraft);
  useLayoutEffect(() => { currentOntologyDraft.current = ontologyDraft; }, [ontologyDraft]);
  useEffect(() => {
    setOntologyAttachment(null);
    setDatabaseOntology(false);
    return () => ontologyRequest.current?.abort();
  }, [effectiveProjectId, activeSessionId, requestedSessionId, requestedNewSessionKey]);
  useEffect(() => () => ontologyRequest.current?.abort(), [input, ontologyAttachment, databaseOntology]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ontologyRequest.current) return;
    const useDatabaseOntology = databaseOntology || Boolean(ontologyCommand);
    const query = input.slice(ontologyCommand?.[0].length ?? 0).trim();
    if (showOntologyCommand || (ontologyCommand && !query)) { selectOntologyCommand(); return; }
    if (useDatabaseOntology && effectiveProjectId === null) {
      setError(`请先选择项目，再使用 ${ONTOLOGY_COMMAND_NAME} 附带本体数据库。`);
      return;
    }
    setOntologyNotice("");
    // Keep empty submissions and embedded editors on their existing path.
    const hasSources = imageAttachments.length > 0 || documentAttachments.length > 0 || pendingMarkdownDocuments.length > 0 || pendingProjectReferences.length > 0 || activeVisualizationCommits.length > 0;
    const typedSkill = embedded ? undefined : skillCommand(query, chatSkills);
    if ((typedSkill || selectedSkills.length > 0) && visualizationType) { setError("技能与图形模式请择一使用，先移除技能或关闭图形模式。"); return; }
    let message = buildVisualizationMessage(query || (!embedded && visualizationType && hasSources ? "请梳理已选资料中的关键关系。" : ""), embedded ? null : visualizationType, activeVisualizationCommits);
    const attachment = ontologyAttachment?.projectId === effectiveProjectId ? ontologyAttachment : null;
    if (query && (useDatabaseOntology || attachment)) {
      const controller = new AbortController();
      ontologyRequest.current = controller;
      setReadingOntology(true);
      try {
        let text: string;
        let notice: string;
        if (useDatabaseOntology && effectiveProjectId !== null) {
          const context = await ontologyApi.databaseContext(effectiveProjectId, controller.signal);
          text = context.text;
          const unavailable = context.unavailable ? `，已跳过 ${context.unavailable} 个不可用连接` : "";
          const limited = context.limited ? `，另有 ${context.limited} 个组件超出本轮上限` : "";
          notice = context.included ? `已附带 ${context.included} 个可用数据库组件${unavailable}${limited}。`
            : `本轮未附带本体数据库${unavailable}${limited}。`;
        } else if (attachment) {
          const parts = await Promise.all(attachment.models.map(model =>
            ontologyApi.lookup(attachment.projectId, model.id, model.version, model.ids, attachment.key, {
              includeDatabasePasswords: attachment.includeDatabasePasswords,
              verifyDatabaseConnections: true,
              signal: controller.signal,
            })));
          text = formatOntologyContext(parts);
          const unavailable = parts.reduce((count, part) => count + (part.unavailable ?? 0), 0);
          notice = unavailable ? `已跳过 ${unavailable} 个不可用数据库组件。` : "";
        } else {
          return;
        }
        if (controller.signal.aborted || currentOntologyDraft.current !== ontologyDraft) return;
        if (text) message += "\n\n" + text;
        setOntologyNotice(notice);
      } catch (ex) {
        if (!controller.signal.aborted && currentOntologyDraft.current === ontologyDraft) setError(ex instanceof Error ? ex.message : "本体查询失败");
        return;
      } finally {
        ontologyRequest.current = null;
        if (!controller.signal.aborted) controller.abort();
        setReadingOntology(false);
      }
    }
    await latestSend.current(message);
  }

  async function saveDrawing(file: File, signal: AbortSignal) {
    signal.throwIfAborted();
    if (imageAttachments.length >= 4) throw new Error("每轮最多添加 4 张图片。");
    if (uploadingImages || uploadingFiles) throw new Error("请等待当前附件上传完成。");
    setUploadingImages(true);
    try {
      const attachment = await uploadChatDrawing(file, signal);
      if (signal.aborted || currentDrawingScope.current !== drawingScope) return;
      setImageAttachments((current) => [...current, { ...attachment, previewUrl: chatImagePreviewUrl(attachment.id) }]);
      setComposerExpanded(true);
      setMarkdownDocumentsRefreshToken((current) => current + 1);
    } finally {
      setUploadingImages(false);
    }
  }

  function closeDrawing() {
    if (currentDrawingScope.current !== drawingScope) return;
    setOpenDrawingScope(null);
    requestAnimationFrame(() => activeComposerRef.current?.focus());
  }

  async function addImages(files: File[]) {
    if (files.length === 0) return;
    if (selectedAgentId !== "codex") {
      setError("请先选择 Codex 本地代理，再添加图片附件。");
      return;
    }
    if (!canAttachImages) {
      setError(imageInputError);
      return;
    }
    const availableSlots = 4 - imageAttachments.length;
    if (availableSlots <= 0) {
      setError("每轮最多添加 4 张图片。");
      return;
    }
    if (files.length > availableSlots) setError(`本轮最多添加 4 张图片，已选择前 ${availableSlots} 张。`);

    setUploadingImages(true);
    try {
      for (const file of files.slice(0, availableSlots)) {
        const attachment = await uploadChatImage(file);
        const previewUrl = URL.createObjectURL(file);
        attachmentPreviewUrlsRef.current.add(previewUrl);
        setImageAttachments((current) => [...current, { ...attachment, previewUrl }]);
      }
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : "图片上传失败，请重试。");
    } finally {
      setUploadingImages(false);
    }
  }

  async function addDocuments(files: File[]) {
    if (files.length === 0) return;
    if (selectedAgentId !== "codex") {
      setError("请先选择 Codex 本地代理，再添加文件附件。");
      return;
    }
    const availableSlots = 4 - documentAttachments.length;
    if (availableSlots <= 0) {
      setError("每轮最多添加 4 个文件附件。");
      return;
    }
    const failures: string[] = [];
    if (files.length > availableSlots) failures.push(`每轮最多添加 4 个文件，已选择前 ${availableSlots} 个。`);
    const scope = documentOpenScope.current;
    setUploadingFiles(true);
    try {
      for (const file of files.slice(0, availableSlots)) {
        if (scope !== documentOpenScope.current) return;
        try {
          const attachment = await uploadChatFile(file);
          if (scope !== documentOpenScope.current) { await deleteChatFile(attachment.id); return; }
          setDocumentAttachments((current) => [...current, attachment]);
        } catch (ex) {
          failures.push(file.name + " · " + (ex instanceof Error ? ex.message : "文件上传失败，请重试。"));
        }
      }
      if (failures.length && scope === documentOpenScope.current) setError(failures.join("  "));
    } finally {
      setUploadingFiles(false);
    }
  }

  async function attachLibraryFile(file: File) {
    const scope = documentOpenScope.current;
    const isImage = isChatImageFile(file);
    if (isImage && !canAttachImages) throw new Error(imageInputError);
    if (!isImage && selectedAgentId !== "codex") throw new Error("请先选择 Codex 本地代理，再关联文件附件。");
    if (uploadingImages || uploadingFiles) throw new Error("请等待当前附件上传完成。");
    if ((isImage ? imageAttachments.length : documentAttachments.length) >= 4) throw new Error("本轮同类附件最多添加 4 个。");
    if (isImage) setUploadingImages(true); else setUploadingFiles(true);
    try {
      if (isImage) {
        const attachment = await uploadChatImage(file);
        if (documentOpenScope.current !== scope) { await deleteChatImage(attachment.id); return; }
        const previewUrl = URL.createObjectURL(file);
        attachmentPreviewUrlsRef.current.add(previewUrl);
        setImageAttachments((current) => [...current, { ...attachment, previewUrl }]);
      } else {
        const attachment = await uploadChatFile(file);
        if (documentOpenScope.current !== scope) { await deleteChatFile(attachment.id); return; }
        setDocumentAttachments((current) => [...current, attachment]);
      }
      setComposerExpanded(true);
    } finally {
      if (isImage) setUploadingImages(false); else setUploadingFiles(false);
    }
  }

  function addAttachments(files: File[]) {
    const readable = files.filter(file => file.size > 0);
    const skipped = files.length - readable.length;
    setError(skipped > 0 ? `有 ${skipped} 个文件为空或无法读取。请通过「添加到聊天」选择原文件。` : null);
    const images = readable.filter(isChatImageFile);
    const documents = readable.filter(file => !isChatImageFile(file));
    if (images.length > 0) void addImages(images);
    if (documents.length > 0) void addDocuments(documents);
  }

  async function removeImage(attachment: ChatImagePreview) {
    setImageAttachments((current) => current.filter((item) => item.id !== attachment.id));
    attachmentPreviewUrlsRef.current.delete(attachment.previewUrl);
    URL.revokeObjectURL(attachment.previewUrl);
    try {
      await deleteChatImage(attachment.id);
    } catch {
      // The server will also clean short-lived image uploads after expiry.
    }
  }

  async function removeDocument(attachment: ChatFileAttachment) {
    setDocumentAttachments((current) => current.filter((item) => item.id !== attachment.id));
    try {
      await deleteChatFile(attachment.id);
    } catch {
      // The server will clean short-lived uploads after expiry.
    }
  }

  function previewDocumentExtraction(attachment: ChatFileAttachment) {
    if (!isChatWorkbook(attachment.file_name) && attachment.extraction_status !== "ready") return;
    setRequestedDocumentAttachment({ ...attachment });
    openInspector(isChatWorkbook(attachment.file_name) ? "workbook" : "uploads");
  }

  const stopping = observedCanvasDelivery?.stopping || sessionStreams.some(stream => stream.status === "streaming" && stream.stopping);
  async function stopGenerating() {
    try {
      if (observedCanvasDelivery?.onStop && sessionStreams.some(stream => stream.id === watchedCommandId && stream.status === "streaming")) {
        await observedCanvasDelivery.onStop();
        return;
      }
      await Promise.all(sessionStreams.filter(stream => stream.status === "streaming" && !stream.deliveryState).map(stream => cancelStream(stream.id)));
    } catch (error) { setError(error instanceof Error ? error.message : "无法确认停止请求。"); }
  }

  const documentOpenScope = useRef("");
  const documentOpenSequence = useRef(0);
  documentOpenScope.current = `${selectedProjectId}:${activeSessionId}`;

  const openInspector = useCallback((tab: InspectorTab) => {
    setInspectorRequestToken((value) => value + 1);
    setRequestedInspectorTab(tab);
    setRightPanelOpen(true);
  }, []);

  const openCodeFile = useCallback((reference: ChatCodeFileReference) => {
    ++documentOpenSequence.current;
    setFileReference(reference);
    openInspector("file");
  }, [openInspector]);

  const openCodeFileReference = useCallback(async (reference: string) => {
    if (!selectedProjectId) return;
    const scope = documentOpenScope.current;
    const sequence = ++documentOpenSequence.current;
    try {
      const resolved = await resolveProjectCodeFileReference(selectedProjectId, reference);
      if (documentOpenScope.current !== scope || documentOpenSequence.current !== sequence) return;
      openCodeFile({ repositoryName: resolved.repository_name, filePath: resolved.file_path, line: resolved.line ?? undefined });
    } catch (error) {
      if (documentOpenScope.current === scope && documentOpenSequence.current === sequence) throw error;
    }
  }, [selectedProjectId, openCodeFile]);

  useLayoutEffect(() => {
    ++documentOpenSequence.current;
    setRequestedDocumentAttachment(null);
    setRequestedMarkdownDocument(null);
    setRequestedKnowledgeChapter(null);
    setFileReference(null);
    setRequestedInspectorTab(null);
  }, [selectedProjectId, activeSessionId]);

  const [requestedPrototypeOutput, setRequestedPrototypeOutput] = useState<ChatPrototypeOutput | null>(null);
  const [requestedPrototypeDocument, setRequestedPrototypeDocument] = useState<CodeProjectMarkdownDocument | null>(null);
  useEffect(() => { setRequestedPrototypeDocument(null); setRequestedPrototypeOutput(null); }, [selectedProjectId, activeSessionId]);

  async function openProjectMarkdownDocument(reference: string) {
    if (!selectedProjectId) return;
    const scope = documentOpenScope.current;
    const sequence = ++documentOpenSequence.current;
    try {
      const document = await resolveProjectDocumentReference(selectedProjectId, reference);
      if (documentOpenScope.current !== scope || documentOpenSequence.current !== sequence) return;
      if (/\.html?$/i.test(document.name)) {
        setRequestedPrototypeOutput(null);
        setRequestedPrototypeDocument(document);
        openInspector("prototype");
      } else {
        setRequestedMarkdownDocument(document);
        openInspector("documents");
      }
    } catch (ex) {
      if (documentOpenScope.current === scope && documentOpenSequence.current === sequence) setError(ex instanceof Error ? ex.message : `无法打开 ${reference}。`);
    }
  }

  function openKnowledgeChapter(chapter: KnowledgeChapterReference) {
    ++documentOpenSequence.current;
    setRequestedKnowledgeChapter({ ...chapter });
    openInspector("chapter");
  }

  return (
    <main className={chatSurface.main}>
      {readingBook ? <ReadingHeader title={readingBook.title} showChat={showReadingChat} toggle={() => setShowReadingChat(show => !show)} /> :
      <header className={chatSurface.header}>
        <div className="flex min-w-0 items-center gap-2 lg:gap-3">
          <button type="button" onClick={() => window.dispatchEvent(new Event("aiagent:mobile-drawer-toggle"))} className="grid h-10 w-10 place-items-center rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="打开工作台抽屉">
            <Menu size={20} />
          </button>
          <div className="hidden h-8 w-8 place-items-center rounded-lg bg-blue-50 text-blue-600 lg:grid">
            <Sparkles size={16} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-slate-950">{activeSessionId ? "当前会话" : t("chat.newChat")}</h1>
            <p className="hidden text-[11px] text-slate-400 lg:block">AI 工作台</p>
          </div>
          {selectedKnowledgeScopes.length > 0 && <span className="hidden max-w-[260px] items-center gap-1 rounded-full border border-amber-100 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 sm:inline-flex"><FolderSearch size={12} className="shrink-0" /><span className="truncate">知识目录 · {selectedKnowledgeScopes.length}</span></span>}
          {selectedProject && (
            <span className="hidden items-center gap-1 rounded-full border border-blue-100 bg-blue-50 px-2 py-1 text-[11px] text-blue-700 sm:inline-flex">
              <Braces size={12} />
              {selectedProject.display_name}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 lg:gap-2">
          <button
            type="button"
            onClick={() =>
              setDebugTraceEnabled((enabled) => {
                const next = !enabled;
                sessionStorage.setItem(chatDebugStorageKey(activeSessionId), next ? "1" : "0");
                return next;
              })
            }
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition ${debugTraceEnabled ? "border-amber-300 bg-amber-50 text-amber-800" : "border-slate-200 bg-white text-slate-500 hover:text-slate-700"}`}
            title="显示请求耗时；Codex 基础诊断默认保存，不记录消息内容"
          >
            <Terminal size={13} />
            Debug
          </button>
          <ClientScanDialog />
          <ChatRuntimeToolbar key={`${selectedProject?.id}:${activeSessionId}`} onPackagePrompt={(prompt) => { setVisualizationType(null); setVisualizationCommits([]); prefillAgentMarkdownPrompt(input.trim() ? `${input}\n\n${prompt}` : prompt); }} project={selectedProject} rightPanelOpen={rightPanelOpen} onToggleRightPanel={() => setRightPanelOpen((current) => !current)} onOpenRuntimePanel={() => openInspector("terminal")} />
          <span className="hidden lg:contents">
            <SidePanelTabLauncher onOpen={openInspector} />
          </span>
          <button type="button" onClick={() => void loadBootstrap()} className="hidden h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:border-blue-300 hover:text-blue-600 lg:inline-flex" aria-label={t("knowledge.refresh")}>
            <RefreshCw size={14} />
          </button>
        </div>
      </header>}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <section className={readingBook ? `min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-3 lg:p-4 ${showReadingChat ? "flex" : "hidden lg:flex"}` : chatSurface.panel}>
          <div className={chatSurface.column}>
            {displayMessages.length === 0 ? (
              readingBook ? <ReadingWelcome mode={readingMode} /> : <EmptyState title={t("chat.heroTitle")} />
            ) : (
              <ChatTimeline key={`history:${activeSessionId ?? "new"}`} sessionId={activeSessionId}
                messages={displayMessages} questions={questions} onPage={loadPage} bottomRequest={bottomRequest}
                thinking={sending && (
                  <div className="mt-5 flex items-center gap-2 text-[12px] text-[var(--muted-foreground)]">
                    <Loader2 size={14} className="animate-spin" />
                    {t("chat.thinking")}
                  </div>
                )}
                renderMessage={row => {
                  const message = liveAnswer && row.id === liveAnswer.id ? liveAnswer : row;
                  const failed = message.status === "error" && message.id.startsWith("stream:") ? streams[message.id.slice("stream:".length)] : undefined;
                  const dismissFailure = () => {
                    if (failed && !dismissFailedStream(failed.id)) return;
                    if (!failed) setError(null);
                    setMessages(items => items.filter(item => item.id !== message.id));
                  };
                  return (
                  <>
                  <MessageBubble
                    reading={!!readingBook}
                    message={message}
                    onDismissFailure={message.status === "error" ? dismissFailure : undefined}
                    onPreviewImage={setPreviewingImage}
                    onRetry={
                      message.role === "assistant" && (!failed || getChatRetryAction(failed))
                        ? () => {
                            if (failed) {
                              retryStream(failed.id);
                              return;
                            }
                            retryHistory.current(message.id);
                          }
                        : undefined
                    }
                    onOpenCodeFile={openCodeFile}
                    onOpenCodeFileReference={openCodeFileReference}
                    onOpenProjectMarkdownDocument={openProjectMarkdownDocument}
                    onOpenKnowledgeChapter={openKnowledgeChapter}
                    scopedKnowledgeChapters={message.role === "assistant" ? scopedKnowledgeChapters : undefined}
                    projectId={selectedProjectId}
                    showDebugTrace={debugTraceEnabled}
                    onWorkbook={previewDocumentExtraction}
                    onOpenPrototype={(output) => { setRequestedPrototypeDocument(null); setRequestedPrototypeOutput(output); openInspector("prototype"); }}
                    onOpenDiagnostics={openDiagnostics}
                  />
                  {failed && <ChatRetryNotice stream={failed} onRetry={() => retryStream(failed.id)} onCancel={dismissFailure} />}
                  </>
                  );
                }} />
            )}

            {!embedded && activeSessionId && (
              <ChatDeliveryQueue key={activeSessionId} sessionId={activeSessionId} sending={sending} onRunning={observeDelivery}
                onResume={commandId => { startStream({ session_id: activeSessionId, command_id: commandId, message: "", resume_queued: true, delivery_intent: "queue" }); }} />
            )}

            {readingBook ? <ReadingComposer key={readingScope} title={readingBook.title} images={imageAttachments}
              mode={readingMode} setMode={setReadingMode} page={readingPage}
              style={explanationStyle} setStyle={setExplanationStyle}
              uploading={uploadingImages} capturePage={() => readingCapture.current?.currentPage()}
              upload={files => readingCapture.current?.upload(files)}
              preview={setPreviewingImage} remove={removeImage} value={input} onChange={setInput}
              lastAnswer={displayMessages.slice().reverse().find(message => message.role === "assistant" && message.status !== "error")?.content}
              projects={codeProjects} projectId={effectiveProjectId} changeProject={changeProject} modelPicker={modelPickerButton}
              send={(message, writeProject) => void sendMessage(message, { writeProject })}
              sending={sending} stop={stopGenerating} stopping={stopping} disabled={loading || !!(requestedSessionId && historyRef.current?.sessionId !== requestedSessionId && !messages.length)}
              imageReady={canAttachImages} /> :
            <form
              onSubmit={handleSubmit}
              onPasteCapture={(event) => {
                const files = getChatClipboardFiles(event.clipboardData);
                if (files.length === 0) return;
                event.preventDefault();
                event.stopPropagation();
                addAttachments(files);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const files = Array.from(event.dataTransfer.files);
                if (files.length === 0) return;
                addAttachments(files);
              }}
              className={`mt-auto ${chatSurface.composer} ${composerExpanded ? "lg:rounded-2xl" : ""}`}
            >
              {showOntologyCommand && <div className="absolute bottom-full left-0 z-50 mb-2 w-72 max-w-full rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                <button type="button" className="flex w-full items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-left text-sm text-blue-800 focus-visible:outline-blue-600" onMouseDown={event => event.preventDefault()} onClick={selectOntologyCommand}>
                  <Braces size={16} aria-hidden="true" /> 附带项目本体数据库 <code className="ml-auto text-xs">{ONTOLOGY_COMMAND_NAME}</code>
                </button>
                <p className="px-3 py-1 text-xs text-slate-600">{effectiveProjectId === null ? "请先选择项目" : "发送时测试连接，附带可用组件"}</p>
              </div>}
              {databaseOntology && <div className="mb-1 flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-800">
                <span>本轮本体数据库 · 发送时测试连接</span>
                <button type="button" aria-label="移除本轮本体数据库" onClick={() => setDatabaseOntology(false)}>移除</button>
              </div>}
              {!databaseOntology && !ontologyCommand && ontologyAttachment && ontologyAttachment.projectId === effectiveProjectId && <div className="mb-1 flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-800">
                <span>本轮本体 · {ontologyAttachment.models.map(model => model.name).join("、")}</span>
                <input aria-label="本轮查询键值" className="max-w-44 rounded border px-2 py-1" placeholder="记录键值（可选）" value={ontologyAttachment.key} maxLength={256}
                  onChange={event => setOntologyAttachment({...ontologyAttachment,key:event.target.value})}/>
                {ontologyAttachment.includeDatabasePasswords && (
                  <button type="button" onClick={() => setOntologyAttachment({...ontologyAttachment,includeDatabasePasswords:false})}>
                    已选附带数据库密码 · 取消
                  </button>
                )}
                <button type="button" onClick={() => setOntologyAttachment(null)}>移除</button>
              </div>}
              {(readingOntology || ontologyNotice) && <p role="status" className="mb-1 px-2 text-xs text-slate-600">{readingOntology ? "正在检查本体数据库连接…" : ontologyNotice}</p>}
              {!embedded && <ChatGoalPanel key={`${effectiveProjectId}:${activeSessionId}:${selectedCodexModelId}`} sessionId={activeSessionId} enabled={!goalDisabledReason} sending={sending} onChange={setGoalRequest} activation={goalActivation} submission={goalSubmission} />}
              {!embedded && (selectedSkills.length > 0 || skillError) && <div className="flex flex-wrap items-center gap-2 px-1 py-1 text-xs">
                {selectedSkills.map(skill => <span key={skill.id} className="inline-flex max-w-full items-center rounded-lg border border-blue-100 bg-blue-50 text-blue-700">
                  <button type="button" title={`预览${skill.name}`} aria-label={`预览${skill.name}`} onClick={() => setPreviewSkill(skill)} className="min-w-0 truncate rounded-l-lg px-2 py-1.5 text-left hover:bg-blue-100 focus-visible:outline-blue-500">{skill.name}<span className="ml-1 text-[10px] text-blue-500">{skill.multi_turn ? "进行中" : "本轮"}</span></button>
                  <button type="button" aria-label={`移除技能 ${skill.name}`} title={skill.multi_turn ? "结束此技能" : "移除此技能"} onClick={() => setSelectedSkills(current => current.filter(item => item.id !== skill.id))} className="mr-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md text-blue-500 hover:bg-blue-100 hover:text-blue-800 focus-visible:outline-blue-500"><X size={13} /></button>
                </span>)}
                {selectedSkills.length > 1 && <button type="button" onClick={() => setSelectedSkills([])} className="shrink-0 rounded px-1 py-1 text-slate-400 hover:text-slate-700">清空技能</button>}
                {skillError && <span role="alert" className="text-red-600">{skillError} <button type="button" onClick={() => { void getChatSkills().then((items) => { setChatSkills(items); setSkillError(null); }).catch((ex) => setSkillError(ex.message)); }}>重试</button></span>}
              </div>}
              {!embedded && <VisualizationToolbar key={`${effectiveProjectId}:${requestedSessionId}`} value={visualizationType} onChange={setVisualizationType} disabled={sending || uploadingImages || uploadingFiles} project={selectedProject} commits={activeVisualizationCommits} onCommitsChange={setVisualizationCommits} activation={visualizationActivation} compact />}
              {imageAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2 border-b border-slate-100 pb-3">
                  {imageAttachments.map((attachment) => (
                    <div key={attachment.id} className="group relative h-16 w-16 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                      <button type="button" onClick={() => setPreviewingImage(attachment)} className="block h-full w-full cursor-zoom-in" aria-label={`放大 ${attachment.file_name}`}>
                        <img src={attachment.previewUrl} alt={attachment.file_name} className="h-full w-full object-cover" />
                      </button>
                      <button type="button" onClick={() => void removeImage(attachment)} className="absolute right-0.5 top-0.5 grid h-5 w-5 place-items-center rounded-full bg-slate-900/75 text-white opacity-0 transition group-hover:opacity-100 focus:opacity-100" aria-label={`移除 ${attachment.file_name}`}>
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {documentAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2 border-b border-slate-100 pb-3">
                  {documentAttachments.map((attachment) => (
                    <div key={attachment.id} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700">
                      <FileText size={15} className="shrink-0 text-blue-600" />
                      {isChatWorkbook(attachment.file_name) ? (
                        <button type="button" className="inline-flex min-w-0 items-center gap-2 hover:underline" title="在右侧预览工作簿，发送时由 Codex 读取原文件" onClick={() => previewDocumentExtraction(attachment)}>
                          <span className="max-w-44 truncate">{attachment.file_name}</span><span className="text-[11px] text-emerald-700">预览表格 · 原件</span>
                        </button>
                      ) : <>
                        <span className="max-w-44 truncate">{attachment.file_name}</span>
                        {isOriginalFile(attachment) ? <span className="text-[11px] text-blue-700">Codex 读取原件</span> :
                          <button type="button" onDoubleClick={() => previewDocumentExtraction(attachment)} title="双击查看提取文本" className="shrink-0 text-[10px] text-emerald-600">{attachment.extraction_status === "ready" ? "文本提取" : "需转换"}</button>}
                      </>}
                      <button type="button" onClick={() => void removeDocument(attachment)} className="grid h-5 w-5 place-items-center rounded text-slate-400 hover:bg-slate-200 hover:text-slate-700" aria-label={`移除 ${attachment.file_name}`}>
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {skillMenuOpen && <ChatSkillPicker anchor={activeComposerRef.current} selectedIds={selectedSkills.map(skill => skill.id)} onDismiss={dismissSkillMenu} previewOpen={Boolean(previewSkill)} goalOption={showGoalOption ? { selected: Boolean(goalRequest), disabledReason: goalDisabledReason, onSelect: selectGoalCommand } : undefined} onProjects={openSkillProjectSearch} items={skillOptions} activeIndex={skillActiveIndex} onActiveIndexChange={setSkillActiveIndex} onSelect={skill => selectChatSkill(skill, true)} onPreview={setPreviewSkill} />}
              {designMode && <button type="button" className="rounded bg-violet-50 px-2 py-1 text-xs text-violet-700" onClick={() => setDesignMode(false)}>设计模式 · 点击退出</button>}
              {collaborationOpen && !embedded && <ChatCollaborationDialog projects={codeProjects} initialProjectId={effectiveProjectId} onClose={() => setCollaborationOpen(false)} onInsert={prompt => { setInput(current => current.trim() ? `${current}\n\n${prompt}` : prompt); setCollaborationOpen(false); requestAnimationFrame(() => activeComposerRef.current?.focus()); }} />}
              {composerMenuAnchor && <ChatComposerMenu onCollaboration={embedded ? undefined : () => { setComposerMenuAnchor(null); setCollaborationOpen(true); }} anchor={composerMenuAnchor} onClose={() => setComposerMenuAnchor(null)} onDrawing={embedded ? undefined : () => { setComposerMenuAnchor(null); setOpenDrawingScope(drawingScope); }} onDesign={embedded ? undefined : () => { setDesignMode(value => !value); setComposerMenuAnchor(null); openInspector("prototype"); }} designMode={designMode} filesEnabled={selectedAgentId === "codex"} onFiles={() => { setComposerMenuAnchor(null); fileInputRef.current?.click(); }} onSkills={embedded ? undefined : () => { openSkillPicker(composerMenuAnchor); setComposerMenuAnchor(null); }} onGoal={embedded ? undefined : () => { setComposerMenuAnchor(null); activeComposerRef.current?.focus(); setGoalActivation(value => value + 1); }} goalDisabledReason={goalDisabledReason} onVisualization={embedded ? undefined : () => { setComposerMenuAnchor(null); setVisualizationActivation(value => value + 1); }}
                promptSuggestionsEnabled={promptSuggestions.enabled}
                onTogglePromptSuggestions={embedded ? undefined : () => {
                  promptSuggestions.toggle();
                  setComposerMenuAnchor(null);
                  activeComposerRef.current?.focus();
                }}
              />}
              {previewSkill && createPortal(<ChatSkillPreview skill={previewSkill} onClose={() => setPreviewSkill(null)} />, document.body)}
              {slashProjectCommand && !skillMenuOpen && (slashProjectCommand.kind === "documents" ? <MarkdownDocumentSlashMenu items={markdownDocumentOptions} loading={markdownDocumentLoading} hasProject={Boolean(selectedProjectId)} activeIndex={activeProjectReferenceIndex} onActiveIndexChange={setActiveProjectReferenceIndex} onSelect={insertMarkdownDocumentReference} /> : slashProjectCommand.kind === "prototypes" ? <PrototypeReferenceSlashMenu items={prototypeReferenceOptions} activeIndex={activeProjectReferenceIndex} onActiveIndexChange={setActiveProjectReferenceIndex} onSelect={insertPrototypeReference} /> : <ProjectReferenceSlashMenu items={projectReferenceOptions} loading={projectReferenceLoading} showDocumentCategory={slashProjectCommand.query.length === 0} activeIndex={activeProjectReferenceIndex} onActiveIndexChange={setActiveProjectReferenceIndex} onOpenDocuments={openMarkdownDocumentSearch} onSelect={insertProjectReference} />)}
              {!embedded && <>
                {sending && latestSessionStream?.deliveryState === "steered" && <p role="status" className="mb-2 text-xs text-blue-700">追加指令已投递给当前任务，等待 Agent 处理。</p>}
                {sending && canFollowUp && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-500"><label className="inline-flex items-center gap-2">继续投递<select aria-label="消息投递方式" value={deliveryIntent} onChange={event => setDeliveryIntent(event.target.value as typeof deliveryIntent)} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-700"><option value="queue">排队继续</option><option value="steer">追加当前任务</option><option value="auto">自动选择</option></select></label><span>停止或失败后，后续消息会暂停保留。</span><button type="submit" disabled={!canSubmitComposer} className="ml-auto rounded-lg bg-blue-600 px-3 py-1.5 text-white disabled:opacity-40">{deliveryIntent === "steer" ? "追加指令" : "投递消息"}</button></div>}
              </>}
              {(promptSuggestions.status || promptSuggestions.projectStarter) && (
                <div role="status" className="mb-1 flex items-center gap-1.5 px-1 text-xs text-slate-500">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{promptSuggestions.status ?? "项目建议"}</span>
                </div>
              )}
              <InlineReferenceComposer value={input} cursor={composerCursor} placeholder="发消息或按住说话" className="min-h-[56px] w-full px-1 py-2 text-[14px] leading-6 lg:hidden" onValueChange={handleComposerChange} onCursorChange={handleComposerCursorChange} onFocus={handleComposerFocus} onKeyDown={handleComposerKeyDown} onRemove={removeInlineReference} onOpenDocument={openProjectMarkdownDocument} suggestion={promptSuggestions.suggestion} onCompositionStart={promptSuggestions.dismiss} />
              {promptSuggestions.suggestion && <button type="button" aria-label={`采用建议：${promptSuggestions.suggestion}`} onClick={event => acceptPromptSuggestion(event.currentTarget)} className="mb-1 min-h-8 rounded-md px-2 text-xs text-blue-700 hover:bg-blue-50 lg:hidden">采用建议</button>}
              <div className="flex items-center gap-1 border-t border-slate-100 pt-2 lg:hidden">
                <button type="button" onClick={event => openComposerMenu(event.currentTarget)} aria-haspopup="menu" aria-expanded={Boolean(composerMenuAnchor)} disabled={sending || uploadingImages || uploadingFiles} title="添加文件、技能、目标或可视化" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-600 hover:bg-slate-100 disabled:opacity-40" aria-label="添加到聊天">
                  {uploadingImages || uploadingFiles ? <Loader2 size={17} className="animate-spin" /> : <Plus size={20} />}
                </button>
                {selectedAgentId === "codex" && <CodexExecutionPermissionControl mode={selectedCodexSandboxMode} onChange={setSelectedCodexSandboxMode} mobile />}
                <div className="min-w-0 flex-1" />
                {modelPickerButton}
                <button type="button" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-blue-700 hover:bg-blue-50" aria-label={t("chat.voiceInput")}><Mic size={18} /></button>
                {sending ? <button type="button" disabled={stopping} onClick={stopGenerating} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-rose-600 text-white" aria-label={stopping ? "正在停止" : "停止生成"}>{stopping ? <Loader2 size={14} className="animate-spin" /> : <Square size={14} fill="currentColor" />}</button>
                  : <button type="submit" disabled={!canSubmitComposer} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-blue-600 text-white disabled:bg-slate-300" aria-label={t("chat.send")}><ArrowUp size={17} /></button>}
              </div>
              {composerExpanded && (
                <div className="mt-2 flex gap-2 border-t border-slate-100 pt-2 lg:hidden">
                  <button type="button" disabled={knowledgeScopeItems.length === 0} onClick={() => setMobilePicker("knowledge-scope")} className="flex min-w-0 flex-1 items-center gap-1 rounded-xl bg-amber-50 px-2.5 text-left text-[12px] text-amber-800 disabled:opacity-50">
                    <FolderSearch size={14} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{selectedKnowledgeScopes.length > 0 ? `知识目录 · ${selectedKnowledgeScopes.length}` : "选择知识目录"}</span>
                    <ChevronDown size={13} className="shrink-0" />
                  </button>
                  {!embeddedProjectLocked && <button type="button" onClick={() => setMobilePicker("project")} className="flex min-w-0 flex-1 items-center gap-1 rounded-xl bg-slate-100 px-2.5 text-left text-[12px] text-slate-600">
                    <Braces size={14} className="shrink-0 text-blue-600" />
                    <span className="min-w-0 flex-1 truncate">{selectedProject?.display_name || "选择项目"}</span>
                    <ChevronDown size={13} className="shrink-0" />
                  </button>}
                </div>
              )}
              <InlineReferenceComposer value={input} cursor={composerCursor} placeholder={t("chat.placeholderShort")} className="hidden min-h-[56px] px-1 pt-1 text-[14px] leading-6 lg:block" onValueChange={handleComposerChange} onCursorChange={handleComposerCursorChange} onFocus={handleComposerFocus} onKeyDown={handleComposerKeyDown} onRemove={removeInlineReference} onOpenDocument={openProjectMarkdownDocument} suggestion={promptSuggestions.suggestion} onCompositionStart={promptSuggestions.dismiss} />
              {promptSuggestions.suggestion && <button type="button" aria-label={`采用建议：${promptSuggestions.suggestion}`} onClick={event => acceptPromptSuggestion(event.currentTarget)} className="mb-1 hidden items-center gap-2 rounded-md px-2 py-1 text-xs text-blue-700 hover:bg-blue-50 lg:inline-flex">采用建议 <kbd className="rounded border border-blue-200 px-1 font-sans text-[10px]">Tab</kbd></button>}
              <div className="hidden items-center justify-between gap-3 border-t border-slate-100 pt-2.5 lg:flex">
                <div ref={contextPickerRef} className="flex min-w-0 items-center gap-2">
                  <input
                    type="file"
                    accept={`${canAttachImages ? "image/png,image/jpeg,image/webp,image/gif," : ""}.pdf,.doc,.docx,.xls,.xlt,.xlsx,.xlsm,.xlsb,.xltx,.xltm,.ppt,.pptx,.html,.htm,.md,.markdown,.txt,.csv,.tsv,.rtf,.epub,.json,.jsonl,.xml,.yaml,.yml,.zip,.rar,.dll`}
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = "";
                      addAttachments(files);
                    }}
                    ref={(element) => {
                      fileInputRef.current = element;
                    }}
                  />
                  <button type="button" onClick={event => openComposerMenu(event.currentTarget)} aria-haspopup="menu" aria-expanded={Boolean(composerMenuAnchor)} disabled={sending || uploadingImages || uploadingFiles} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40" aria-label="添加到聊天" title={"添加文件、技能、目标或可视化"}>
                    {uploadingImages || uploadingFiles ? <Loader2 size={16} className="animate-spin" /> : <Plus size={19} />}
                  </button>
                  {selectedAgentId === "codex" && <CodexExecutionPermissionControl mode={selectedCodexSandboxMode} onChange={setSelectedCodexSandboxMode} />}
                </div>

                <div className="flex min-w-0 items-center gap-2">
                  <KnowledgeScopePicker
                    nodes={knowledgeResourceNodes}
                    selectedUris={selectedKnowledgeScopeUris}
                    open={openContextPicker === "knowledge-scope"}
                    disabled={loading || knowledgeResourceNodes.length === 0}
                    onOpen={() => setOpenContextPicker((current) => (current === "knowledge-scope" ? null : "knowledge-scope"))}
                    onCancel={() => setOpenContextPicker(null)}
                    onApply={(uris) => {
                      setSelectedKnowledgeScopeUris(uris);
                      setOpenContextPicker(null);
                      const scopedKnowledgeBases = knowledgeResourceNodes
                        .filter((node) => node.kind === "file" && node.knowledge_base_name && uris.some(uri => node.uri === uri || (uri.endsWith("/") && node.uri.startsWith(uri))))
                        .map((node) => node.knowledge_base_name as string)
                        .filter((name, index, names) => names.findIndex((item) => item.toLocaleLowerCase() === name.toLocaleLowerCase()) === index);
                      if (scopedKnowledgeBases.length > 0) setSelectedKbNames(scopedKnowledgeBases);
                    }}
                  />
                  {!embeddedProjectLocked && <ContextMultiSelect
                    icon={<Braces size={15} />}
                    label="项目"
                    items={codeProjects.map((project) => ({
                      id: String(project.id),
                      label: project.display_name,
                      description: `${project.root_path} · ${project.repository_count} 个代码库`,
                      rootPath: project.root_path,
                    }))}
                    selectedIds={selectedProjectId ? [String(selectedProjectId)] : []}
                    open={openContextPicker === "project"}
                    searchable
                    emptyText="暂无已配置项目"
                    onToggleOpen={() => setOpenContextPicker((current) => (current === "project" ? null : "project"))}
                    onToggle={(id) => changeProject(selectedProjectId === Number(id) ? null : Number(id))}
                  />}
                  {modelPickerButton}
                  <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100" aria-label={t("chat.voiceInput")}>
                    <Mic size={16} />
                  </button>
                  {sending ? (
                    <button type="button" disabled={stopping} onClick={stopGenerating} className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-rose-600 text-white shadow-sm shadow-rose-200 transition hover:bg-rose-700" aria-label={stopping ? "正在停止" : "Stop generating"} title={stopping ? "正在停止" : "Stop generating"}>
                      {stopping ? <Loader2 size={15} className="animate-spin" /> : <Square size={15} fill="currentColor" />}
                    </button>
                  ) : (
                    <button type="submit" disabled={!canSubmitComposer} className={chatSurface.send} aria-label={t("chat.send")}>
                      <ArrowUp size={17} />
                    </button>
                  )}
                </div>
              </div>
            </form>}

            {error && <div role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
              <p>{error}</p>
              {error.startsWith("图片上传未开启：") && <div className="mt-2 flex flex-wrap items-center gap-3">
                <Link href="/settings/admin/agents#model-image-settings" target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-2">前往模型图片设置</Link>
                <button type="button" onClick={() => window.dispatchEvent(new Event(CODEX_POLICY_CHANGED_EVENT))} className="inline-flex items-center gap-1 rounded border border-red-200 bg-white px-2 py-1 text-xs hover:bg-red-50"><RefreshCw size={12}/>刷新图片配置</button>
              </div>}
            </div>}
          </div>
        </section>
        {readingBook && <ReadingPdf book={readingBook} controls={readingCapture} onBusy={setUploadingImages} onError={setError} onPage={setReadingPage} count={imageAttachments.length} scope={readingScope}
          hidden={showReadingChat} nextPage={nextReadingPage(displayMessages)} inspector={rightPanelOpen} disabledReason={canAttachImages ? "" : imageInputError}
          onAttach={items => {
            const previews = items.map(({ file, ...item }) => {
              const previewUrl = URL.createObjectURL(file);
              attachmentPreviewUrlsRef.current.add(previewUrl);
              return { ...item, previewUrl };
            });
            setImageAttachments(current => [...current, ...previews]);
            setShowReadingChat(true);
          }} />}
        <ChatInspectorPanel requestedPrototypeOutput={requestedPrototypeOutput} requestedPrototypeDocument={requestedPrototypeDocument} prototypeMessages={prototypeMessages} key={`${selectedProject?.id}:${activeSessionId}`} libraryScope={activeSessionId ?? ""} onAttachLibraryFile={attachLibraryFile} isOpen={rightPanelOpen} project={selectedProject} fileReference={fileReference} requestToken={inspectorRequestToken} requestedTab={requestedInspectorTab} requestedMarkdownDocument={requestedMarkdownDocument} requestedKnowledgeChapter={requestedKnowledgeChapter} requestedDocumentAttachment={requestedDocumentAttachment} refreshToken={markdownDocumentsRefreshToken} onInsertMarkdownReference={appendMarkdownDocumentReference} onPrepareAgentMarkdown={prefillAgentMarkdownPrompt} onAttachOntology={setOntologyAttachment} onOntologyModelChange={updateAttachedModel} onInsertOntologyContext={(text) => prefillAgentMarkdownPrompt(input.trim() ? `${input}\n\n${text}` : text)} onClose={() => setRightPanelOpen(false)} />
        {openDrawingScope === drawingScope && <ChatDrawingDialog key={drawingScope} onClose={closeDrawing} onSave={saveDrawing}
          attachmentFull={imageAttachments.length >= 4} imageNote={canAttachImages ? undefined : "发送此图片时，请选择已开启图片输入的 Codex 模型。"} />}
        {diagnosticDialogOpen && <ChatDiagnosticsDialog traces={storedDiagnostics} runs={agentRuns} loading={diagnosticsLoading} onClose={() => setDiagnosticDialogOpen(false)} />}
        {previewingImage && <ImageLightbox attachment={previewingImage} onClose={() => setPreviewingImage(null)}
          gallery={readingBook ? displayMessages.find(message => message.attachments?.some(item => item.id === previewingImage.id))?.attachments ?? imageAttachments : undefined}
          onSelect={setPreviewingImage} />}
      </div>
      <KnowledgeScopePicker
        mobile
        nodes={knowledgeResourceNodes}
        selectedUris={selectedKnowledgeScopeUris}
        open={mobilePicker === "knowledge-scope"}
        disabled={knowledgeResourceNodes.length === 0}
        onOpen={() => setMobilePicker("knowledge-scope")}
        onCancel={() => setMobilePicker(null)}
        onApply={(uris) => {
          setSelectedKnowledgeScopeUris(uris);
          setMobilePicker(null);
          const scopedKnowledgeBases = knowledgeResourceNodes
            .filter((node) => node.kind === "file" && node.knowledge_base_name && uris.some(uri => node.uri === uri || (uri.endsWith("/") && node.uri.startsWith(uri))))
            .map((node) => node.knowledge_base_name as string)
            .filter((name, index, names) => names.findIndex((item) => item.toLocaleLowerCase() === name.toLocaleLowerCase()) === index);
          if (scopedKnowledgeBases.length > 0) setSelectedKbNames(scopedKnowledgeBases);
        }}
      />
      <MobileOptionSheet
        open={mobilePicker === "project"}
        title="选择项目"
        items={[
          { id: "", label: "不绑定项目", description: "发起通用对话，不附带代码库上下文" },
          ...codeProjects.map(project => ({
            id: String(project.id),
            label: project.display_name,
            description: `${project.repository_count} 个代码库 · ${project.root_path}`,
          })),
        ]}
        selectedId={selectedProjectId ? String(selectedProjectId) : ""}
        onClose={() => setMobilePicker(null)}
        onSelect={id => { changeProject(id ? Number(id) : null); setMobilePicker(null); }}
      />
      {modelPickerAnchor && <ChatModelPicker
        anchor={modelPickerAnchor}
        groups={readingBook ? modelGroups.filter(group => group.id === "codex") : modelGroups}
        activeProvider={selectedAgentId}
        activeModelId={activeModelId}
        reasoning={{
          options: codexReasoningEfforts.map(id => ({ id, label: codexReasoningEffortLabel(id) })),
          selected: selectedCodexReasoningEffort,
          locked: codexModelPolicy?.allow_chat_reasoning_effort_override === false,
          onSelect: setSelectedCodexReasoningEffort,
        }}
        fast={canUseCodexFast ? { enabled: codexFastMode === true, onToggle: () => setCodexFastMode(enabled => !enabled) } : undefined}
        onSelect={(provider, modelId) => {
          setSelectedAgentId(provider);
          if (provider === "codex") {
            setSelectedCodexModelId(modelId);
            onEmbeddedCodexModelChange?.(modelId);
          } else if (provider === "") setSelectedModelId(modelId);
        }}
        onClose={() => setModelPickerAnchor(null)}
      />}
    </main>
  );
}

function findSlashProjectCommand(value: string, cursor: number, preferPrototypes = false): SlashProjectCommand | null {
  const beforeCursor = value.slice(0, cursor);
  const match = /(^|\s)\/([^\s]*)(?:\s([^\n]*))?$/.exec(beforeCursor);
  if (!match) return null;
  const start = beforeCursor.length - match[0].length + match[1].length;
  const command = match[2].toLowerCase();
  if (command === "spec") return { start, end: cursor, query: match[3]?.trim() ?? "", kind: "documents" };
  return { start, end: cursor, query: match[2], kind: preferPrototypes ? "prototypes" : "projects" };
}

function extractPrototypeReferenceIds(value: string): number[] {
  const ids = new Set<number>();
  for (const match of value.matchAll(/\[\[原型:[^\]|]+\|(\d+)\]\]/g)) {
    const id = Number(match[1]);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
}

function prototypeReferenceToken(file: Pick<EmbeddedPrototypeFile, "id" | "name">): string {
  return `[[原型:${file.name}|${file.id}]]`;
}

function extractProjectReferenceIds(value: string): number[] {
  const ids = new Set<number>();
  for (const match of value.matchAll(/\[\[项目:[^\]|]+\|(\d+)\]\]/g)) {
    const id = Number(match[1]);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
}

function addProjectReference(items: CodeProjectReference[], project: CodeProjectReference): CodeProjectReference[] {
  return items.some((item) => item.id === project.id) ? items : [...items, project];
}

function projectReferenceToken(project: CodeProjectReference): string {
  return `[[项目:${project.display_name}|${project.id}]]`;
}

function mergeProjectReferenceIds(existing: number[], projects: CodeProjectReference[]): number[] {
  return [...new Set([...existing, ...projects.map((project) => project.id)])];
}

function extractMarkdownDocumentReferences(value: string): Array<{ repository_name: string; path: string }> {
  const references = new Map<string, { repository_name: string; path: string }>();
  for (const match of value.matchAll(/\[\[文档:[^\]|]+\|([^\]|]+)\|([^\]|]+)\]\]/g)) {
    const repository_name = match[1].trim();
    const path = match[2].trim();
    if (repository_name && path)
      references.set(`${repository_name}\u0000${path}`, {
        repository_name,
        path,
      });
  }
  return [...references.values()];
}

function markdownDocumentKey(document: Pick<CodeProjectMarkdownDocument, "repository_name" | "path">): string {
  return `${document.repository_name}\u0000${document.path}`;
}

function addMarkdownDocumentReference(items: CodeProjectMarkdownDocument[], document: CodeProjectMarkdownDocument): CodeProjectMarkdownDocument[] {
  return items.some((item) => markdownDocumentKey(item) === markdownDocumentKey(document)) ? items : [...items, document];
}

function markdownDocumentReferenceToken(document: CodeProjectMarkdownDocument): string {
  return `[[文档:${document.name}|${document.repository_name}|${document.path}]]`;
}

function mergeMarkdownDocumentReferences(existing: Array<{ repository_name: string; path: string }>, documents: CodeProjectMarkdownDocument[]): Array<{ repository_name: string; path: string }> {
  const references = new Map(existing.map((item) => [`${item.repository_name}\u0000${item.path}`, item]));
  documents.forEach((document) =>
    references.set(markdownDocumentKey(document), {
      repository_name: document.repository_name,
      path: document.path,
    }),
  );
  return [...references.values()];
}

function markdownDocumentUpdatedAt(document: CodeProjectMarkdownDocument): number {
  const value = document.updated_at ? Date.parse(document.updated_at) : Number.NaN;
  return Number.isFinite(value) ? value : 0;
}

function formatMarkdownDocumentUpdatedAt(document: CodeProjectMarkdownDocument): string {
  const timestamp = markdownDocumentUpdatedAt(document);
  if (!timestamp) return "更新时间未知";
  const elapsed = Date.now() - timestamp;
  if (elapsed >= 0 && elapsed < 60_000) return "刚刚更新";
  if (elapsed >= 0 && elapsed < 3_600_000) return `${Math.max(1, Math.floor(elapsed / 60_000))} 分钟前`;
  if (elapsed >= 0 && elapsed < 86_400_000) return `${Math.max(1, Math.floor(elapsed / 3_600_000))} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(timestamp);
}

type InlineReferenceSegment = {
  token: string;
  kind: "project" | "document" | "prototype";
  label: string;
  documentReference?: string;
};

function inlineReferenceSegments(value: string): Array<string | InlineReferenceSegment> {
  const result: Array<string | InlineReferenceSegment> = [];
  const expression = /\[\[(项目|文档|原型):([^\]|]+)\|([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let cursor = 0;
  for (const match of value.matchAll(expression)) {
    if (match.index! > cursor) result.push(value.slice(cursor, match.index));
    result.push({
      token: match[0],
      kind: match[1] === "项目" ? "project" : match[1] === "文档" ? "document" : "prototype",
      label: match[2],
      documentReference: match[1] === "文档" && match[4] ? `${match[3]}/${match[4]}` : undefined,
    });
    cursor = match.index! + match[0].length;
  }
  if (cursor < value.length) result.push(value.slice(cursor));
  return result;
}

function inlineReferenceBeforeCursor(value: string, cursor: number): { token: string; start: number } | null {
  let start = 0;
  for (const segment of inlineReferenceSegments(value)) {
    if (typeof segment === "string") {
      start += segment.length;
      continue;
    }
    if (start + segment.token.length === cursor) return { token: segment.token, start };
    start += segment.token.length;
  }
  return null;
}

function inlineComposerValue(node: Node, appendBlockBreak = false): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node instanceof HTMLElement && node.dataset.inlineReference) return node.dataset.inlineReference;
  if (node instanceof HTMLElement && node.tagName === "BR") return "\n";
  const value = Array.from(node.childNodes)
    .map((child) => inlineComposerValue(child, true))
    .join("");
  return appendBlockBreak && node instanceof HTMLElement && node.tagName === "DIV" && value ? `${value}\n` : value;
}

function inlineComposerCursor(element: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return inlineComposerValue(element).length;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.startContainer)) return inlineComposerValue(element).length;
  const before = range.cloneRange();
  before.selectNodeContents(element);
  before.setEnd(range.startContainer, range.startOffset);
  return inlineComposerValue(before.cloneContents()).length;
}

function inlineComposerNodeLength(node: Node): number {
  return inlineComposerValue(node).length;
}

function setInlineComposerSelection(element: HTMLElement, offset: number) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  let remaining = Math.max(0, offset);
  for (const child of Array.from(element.childNodes)) {
    const length = inlineComposerNodeLength(child);
    if (remaining > length) {
      remaining -= length;
      continue;
    }
    if (child.nodeType === Node.TEXT_NODE) range.setStart(child, Math.min(remaining, child.textContent?.length ?? 0));
    else if (child instanceof HTMLElement && child.dataset.inlineReference) remaining === 0 ? range.setStartBefore(child) : range.setStartAfter(child);
    else range.setStartBefore(child);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return;
  }
  range.selectNodeContents(element);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function renderInlineComposerValue(element: HTMLElement, value: string) {
  const fragment = document.createDocumentFragment();
  for (const segment of inlineReferenceSegments(value)) {
    if (typeof segment === "string") {
      fragment.append(document.createTextNode(segment));
      continue;
    }
    const wrapper = document.createElement("span");
    wrapper.contentEditable = "false";
    wrapper.dataset.inlineReference = segment.token;
    wrapper.className = "mx-0.5 inline-flex max-w-[220px] align-middle";
    const chip = document.createElement("span");
    if (segment.documentReference) {
      chip.dataset.inlineReferenceOpen = segment.documentReference;
      chip.setAttribute("role", "button");
      chip.tabIndex = 0;
      chip.title = "在右侧项目文档中打开";
    }
    chip.className = `inline-flex max-w-full items-center rounded-lg border border-blue-200 bg-blue-50 py-1 pl-2 text-[11px] text-blue-800 ${segment.documentReference ? "cursor-pointer hover:border-blue-300 hover:bg-blue-100" : ""}`;
    const label = document.createElement("span");
    label.className = "truncate font-medium";
    label.textContent = `${segment.kind === "project" ? "项目" : segment.kind === "document" ? "文档" : "原型"}：${segment.label}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.inlineReferenceRemove = segment.token;
    remove.className = "ml-1 grid h-5 w-5 shrink-0 place-items-center rounded text-blue-600 hover:bg-blue-100";
    remove.setAttribute("aria-label", `移除 ${segment.label}`);
    remove.textContent = "×";
    chip.append(label, remove);
    wrapper.append(chip);
    fragment.append(wrapper);
  }
  element.replaceChildren(fragment);
}

function CodexExecutionPermissionControl({ mode, onChange, mobile = false }: { mode: CodexSandboxMode; onChange: (mode: CodexSandboxMode) => void; mobile?: boolean }) {
  const [open, setOpen] = useState(false);
  const controlRef = useRef<HTMLDivElement | null>(null);
  const options: Array<{
    mode: CodexSandboxMode;
    label: string;
    title: string;
  }> = [
    {
      mode: "full-access",
      label: "完全控制",
      title: "不使用沙箱，允许直接修改",
    },
    {
      mode: "workspace-write",
      label: "工作区写入",
      title: "仅允许在当前项目内写入",
    },
    { mode: "read-only", label: "只读分析", title: "只读取代码，不修改文件" },
  ];
  const selected = options.find((option) => option.mode === mode) ?? options[0];
  const Icon = mode === "full-access" ? ShieldAlert : mode === "workspace-write" ? ShieldCheck : Eye;
  const tone = mode === "full-access" ? "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100" : mode === "workspace-write" ? "border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100" : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100";

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !controlRef.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointerDown);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointerDown);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={controlRef} className="relative shrink-0">
      <button type="button" onClick={() => setOpen((current) => !current)} className={`grid place-items-center rounded-lg border transition ${mobile ? "h-9 w-9 rounded-xl" : "h-8 w-8"} ${tone}`} aria-label={`Codex 执行权限：${selected.label}`} aria-expanded={open} title={`Codex 执行权限：${selected.label}`}>
        <Icon size={mobile ? 17 : 16} />
      </button>
      {open && (
        <div
          className={`absolute bottom-full z-50 mb-2 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl ${mobile ? "right-0" : "left-0"}`}
          style={{
            width: "184px",
            minWidth: "184px",
            maxWidth: "calc(100vw - 24px)",
          }}
          role="menu"
          aria-label="选择 Codex 执行权限"
        >
          {options.map((option) => {
            const OptionIcon = option.mode === "full-access" ? ShieldAlert : option.mode === "workspace-write" ? ShieldCheck : Eye;
            const active = option.mode === mode;
            return (
              <button
                key={option.mode}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  onChange(option.mode);
                  setOpen(false);
                }}
                title={option.title}
                className={`flex h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 text-left text-xs transition ${active ? "bg-violet-50 text-violet-800" : "text-slate-700 hover:bg-slate-50"}`}
              >
                <OptionIcon size={16} className={`shrink-0 ${option.mode === "full-access" ? "text-amber-600" : option.mode === "workspace-write" ? "text-violet-600" : "text-slate-500"}`} />
                <span className="min-w-0 flex-1 truncate whitespace-nowrap font-medium">{option.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InlineReferenceComposer({ value, cursor, placeholder, className, onValueChange, onCursorChange, onFocus, onKeyDown, onRemove, onOpenDocument, suggestion, onCompositionStart }: {
  value: string; cursor: number; placeholder: string; className: string;
  onValueChange: (value: string, cursor: number) => void;
  onCursorChange: (cursor: number) => void;
  onFocus: (element: HTMLDivElement, cursor: number) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>, cursor: number) => void;
  onRemove: (token: string) => void;
  onOpenDocument: (reference: string) => void;
  suggestion: string | null;
  onCompositionStart: () => void;
}) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const compositionRef = useRef(false);
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor || compositionRef.current || inlineComposerValue(editor) === value) return;
    renderInlineComposerValue(editor, value);
    if (document.activeElement === editor) setInlineComposerSelection(editor, cursor);
  }, [value, cursor]);
  const read = (element: HTMLDivElement) => onValueChange(inlineComposerValue(element), inlineComposerCursor(element));
  const handleReferenceClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-inline-reference-remove]") : null;
    const token = target?.dataset.inlineReferenceRemove;
    if (token) {
      onRemove(token);
      return;
    }
    const documentReference = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-inline-reference-open]")?.dataset.inlineReferenceOpen : undefined;
    if (documentReference) onOpenDocument(documentReference);
  };
  return (
    <div
      ref={editorRef}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label="聊天输入，输入斜杠可引用项目"
      aria-keyshortcuts={suggestion ? "Tab ArrowRight" : undefined}
      data-placeholder={suggestion ?? placeholder}
      onCompositionStart={() => {
        compositionRef.current = true;
        onCompositionStart();
      }}
      onCompositionEnd={(event) => {
        compositionRef.current = false;
        read(event.currentTarget);
      }}
      onInput={(event) => {
        if (!compositionRef.current) read(event.currentTarget);
      }}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData("text/plain");
        if (!text) return;
        document.execCommand("insertText", false, text);
      }}
      onFocus={(event) => onFocus(event.currentTarget, inlineComposerCursor(event.currentTarget))}
      onSelect={(event) => onCursorChange(inlineComposerCursor(event.currentTarget))}
      onKeyDown={(event) => {
        if (compositionRef.current) return;
        const documentReference = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-inline-reference-open]")?.dataset.inlineReferenceOpen : undefined;
        if (documentReference && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onOpenDocument(documentReference);
          return;
        }
        onKeyDown(event, inlineComposerCursor(event.currentTarget));
      }}
      onMouseDown={(event) => {
        if ((event.target as Element).closest("button[data-inline-reference-remove], [data-inline-reference-open]")) event.preventDefault();
      }}
      onClick={handleReferenceClick}
      className={`workspace-scroll max-h-36 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words text-slate-800 outline-none empty:before:pointer-events-none empty:before:content-[attr(data-placeholder)] empty:before:text-slate-400 ${className}`}
    />
  );
}

function InlineReferenceText({ value }: { value: string }) {
  return (
    <>
      {inlineReferenceSegments(value).map((segment, index) =>
        typeof segment === "string" ? (
          segment
        ) : (
          <span key={`${segment.token}-${index}`} className="mx-0.5 inline-flex items-center rounded-md bg-white/15 px-1.5 py-0.5 text-[11px] text-white">
            <span className="mr-1">{segment.kind === "project" ? <Braces size={12} /> : segment.kind === "document" ? <FileText size={12} /> : <FileCode2 size={12} />}</span>
            {segment.label}
          </span>
        ),
      )}
    </>
  );
}

function humanizeInlineReferenceTokens(value: string): string {
  return value.replace(/\[\[项目:([^\]|]+)\|[^\]]+\]\]/g, "【项目：$1】").replace(/\[\[文档:([^\]|]+)\|[^\]]+\]\]/g, "【文档：`$1`】").replace(/\[\[原型:([^\]|]+)\|[^\]]+\]\]/g, "【原型：`$1.html`】");
}

function PrototypeReferenceSlashMenu({ items, activeIndex, onActiveIndexChange, onSelect }: { items: EmbeddedPrototypeFile[]; activeIndex: number; onActiveIndexChange: (index: number) => void; onSelect: (file: EmbeddedPrototypeFile) => void }) {
  return (
    <div role="listbox" aria-label="引用原型文件" className="absolute bottom-full left-2 right-2 z-50 mb-2 overflow-hidden rounded-2xl border border-violet-200 bg-white p-1.5 shadow-[0_18px_42px_rgba(15,23,42,0.2)] lg:left-4 lg:right-auto lg:w-[380px]">
      <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] font-semibold text-slate-500">
        <FileCode2 size={14} className="text-violet-600" />
        <span>引用原型文件</span>
        <span className="ml-auto font-normal">↑↓ 选择 · Enter 插入</span>
      </div>
      <div className="max-h-60 overflow-y-auto">
        {items.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs leading-5 text-slate-500">没有匹配的 HTML 文件。</p>
        ) : (
          items.map((file, index) => {
            const active = index === activeIndex;
            return (
              <button key={file.id} type="button" role="option" aria-selected={active} onMouseEnter={() => onActiveIndexChange(index)} onPointerDown={(event) => { event.preventDefault(); onSelect(file); }} className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${active ? "bg-violet-50 text-violet-950" : "hover:bg-slate-50"}`}>
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${active ? "bg-violet-600 text-white" : "bg-violet-100 text-violet-600"}`}><FileCode2 size={15} /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{file.name}.html</span><span className="mt-0.5 block truncate text-[11px] text-slate-500">将完整内容交给 AI 修改</span></span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function ProjectReferenceSlashMenu({ items, loading, showDocumentCategory, activeIndex, onActiveIndexChange, onOpenDocuments, onSelect }: { items: CodeProjectReference[]; loading: boolean; showDocumentCategory: boolean; activeIndex: number; onActiveIndexChange: (index: number) => void; onOpenDocuments: () => void; onSelect: (project: CodeProjectReference) => void }) {
  return (
    <div id="chat-project-reference-menu" role="listbox" aria-label="引用其他项目" className="absolute bottom-full left-2 right-2 z-50 mb-2 overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_42px_rgba(15,23,42,0.2)] lg:left-4 lg:right-auto lg:w-[380px]">
      <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] font-semibold text-slate-500">
        <FolderSearch size={14} className="text-blue-600" />
        <span>引用其他项目</span>
        <span className="ml-auto font-normal">↑↓ 选择 · Enter 插入</span>
      </div>
      <div className="max-h-60 overflow-y-auto">
        {showDocumentCategory && (
          <button
            type="button"
            onPointerDown={(event) => {
              event.preventDefault();
              onOpenDocuments();
            }}
            className="mb-1 flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-blue-100 bg-blue-50/70 px-2.5 py-2 text-left text-blue-900 transition hover:bg-blue-100"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-600 text-white">
              <FileText size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold">项目文档</span>
              <span className="mt-0.5 block text-[11px] text-blue-700">搜索当前项目的 Markdown 文档</span>
            </span>
            <span className="text-[11px] font-medium text-blue-600">/spec</span>
          </button>
        )}
        {loading ? (
          <div className="flex min-h-12 items-center gap-2 px-3 text-xs text-slate-500">
            <Loader2 size={15} className="animate-spin" />
            正在查找可访问项目…
          </div>
        ) : items.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs leading-5 text-slate-500">没有可引用的其他项目。</p>
        ) : (
          items.map((project, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={project.id}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => onActiveIndexChange(index)}
                onPointerDown={(event) => {
                  event.preventDefault();
                  onSelect(project);
                }}
                className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${active ? "bg-blue-50 text-blue-950" : "hover:bg-slate-50"}`}
              >
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg text-xs font-bold ${active ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"}`}>{project.display_name.slice(0, 1).toUpperCase()}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">{project.display_name}</span>
                  {project.description && <span className="mt-0.5 block truncate text-[11px] text-slate-500">{project.description}</span>}
                </span>
                <span className="shrink-0 text-[10px] text-slate-400">#{project.id}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function MarkdownDocumentSlashMenu({ items, loading, hasProject, activeIndex, onActiveIndexChange, onSelect }: { items: CodeProjectMarkdownDocument[]; loading: boolean; hasProject: boolean; activeIndex: number; onActiveIndexChange: (index: number) => void; onSelect: (document: CodeProjectMarkdownDocument) => void }) {
  return (
    <div id="chat-project-reference-menu" role="listbox" aria-label="搜索当前项目的 Markdown 文档" className="absolute bottom-full left-2 right-2 z-50 mb-2 overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_42px_rgba(15,23,42,0.2)] lg:left-4 lg:right-auto lg:w-[420px]">
      <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] font-semibold text-slate-500">
        <FileText size={14} className="text-blue-600" />
        <span>项目文档 · /spec</span>
        <span className="ml-auto font-normal text-blue-600">最近更新优先 · ↑↓ 选择 · Enter 插入</span>
      </div>
      <div className="max-h-60 overflow-y-auto">
        {!hasProject ? (
          <p className="px-3 py-4 text-center text-xs leading-5 text-slate-500">请先选择当前项目，再使用 /spec 搜索其 Markdown 文档。</p>
        ) : loading ? (
          <div className="flex min-h-12 items-center gap-2 px-3 text-xs text-slate-500">
            <Loader2 size={15} className="animate-spin" />
            正在搜索项目文档…
          </div>
        ) : items.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs leading-5 text-slate-500">没有符合条件的 Markdown 文档。</p>
        ) : (
          items.map((document, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={`${document.repository_name}:${document.path}`}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => onActiveIndexChange(index)}
                onPointerDown={(event) => {
                  event.preventDefault();
                  onSelect(document);
                }}
                className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${active ? "bg-blue-50 text-blue-950" : "hover:bg-slate-50"}`}
              >
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${active ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"}`}>
                  <FileText size={15} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">{document.name}</span>
                  <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                    {document.repository_name} / {document.path}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] text-slate-400">{formatMarkdownDocumentUpdatedAt(document)}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function codexReasoningEffortLabel(effort: string) {
  return (
    (
      {
        minimal: "极轻",
        none: "无",
        low: "轻度",
        medium: "中",
        high: "高",
        xhigh: "极高",
        max: "最高",
      } as Record<string, string>
    )[effort] ?? effort
  );
}

type ContextPickerItem = {
  id: string;
  label: string;
  description?: string;
  rootPath?: string;
};

function SidePanelTabLauncher({ onOpen }: { onOpen: (tab: InspectorTab) => void }) {
  const [open, setOpen] = useState(false);
  const launcherRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !launcherRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      launcherRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const options: Array<{
    tab: InspectorTab;
    label: string;
    shortcut: string;
    icon: typeof FileCode2;
  }> = [
    { tab: "prototype", label: "原型设计", shortcut: "", icon: FileCode2 },
    { tab: "ontology", label: "本体模型", shortcut: "", icon: BookOpen },
    { tab: "uploads", label: "资料库", shortcut: "", icon: BookOpen },
    { tab: "documents", label: "项目文档", shortcut: "", icon: FileText },
    { tab: "file", label: "文件", shortcut: "Ctrl+P", icon: FileCode2 },
    { tab: "preview", label: "浏览器", shortcut: "Ctrl+I", icon: Globe2 },
  ];

  return (
    <div ref={launcherRef} className="relative">
      <button type="button" onClick={() => setOpen((current) => !current)} className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border bg-white shadow-sm transition ${open ? "border-blue-300 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600 hover:border-blue-300 hover:text-blue-600"}`} aria-label="Open side panel tab" aria-expanded={open}>
        <Plus size={16} />
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-50 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-[0_18px_42px_rgba(15,23,42,0.2)]">
          {options.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.tab}
                type="button"
                onClick={() => {
                  onOpen(option.tab);
                  setOpen(false);
                }}
                className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-slate-700 transition hover:bg-slate-100"
              >
                <Icon size={16} className="text-slate-500" />
                <span className="flex-1">{option.label}</span>
                {option.shortcut && <kbd className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{option.shortcut}</kbd>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function isChatKnowledgeScopeNode(node: KnowledgeResourceNode): boolean {
  if (node.kind === "directory") return node.uri.endsWith("/") && !["viking://resources/", "viking://projects/", "viking://user/"].includes(node.uri);
  // Select the original document, rather than implying chapter-level retrieval for generated outputs.
  return node.kind === "file" && !!node.document_id && !node.source_uri && !node.uri.includes("/_parsed/") && !node.uri.includes("/_compiled/");
}

function KnowledgeScopePicker({ nodes, selectedUris, open, disabled = false, mobile = false, onOpen, onCancel, onApply }: {
  nodes: KnowledgeResourceNode[];
  selectedUris: string[];
  open: boolean;
  disabled?: boolean;
  mobile?: boolean;
  onOpen: () => void;
  onCancel: () => void;
  onApply: (uris: string[]) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [draftUris, setDraftUris] = useState<string[]>(selectedUris);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [searchTerm, setSearchTerm] = useState("");
  const scopeNodes = useMemo(() => nodes
    .filter(isChatKnowledgeScopeNode)
    .sort((left, right) => left.uri.localeCompare(right.uri)), [nodes]);
  const scopeNodeSet = useMemo(() => new Set(scopeNodes.map((node) => node.uri)), [scopeNodes]);
  const children = useMemo(() => {
    const map = new Map<string, KnowledgeResourceNode[]>();
    for (const node of scopeNodes) {
      const parent = node.parent_uri && scopeNodeSet.has(node.parent_uri) ? node.parent_uri : "";
      const bucket = map.get(parent) ?? [];
      bucket.push(node);
      map.set(parent, bucket);
    }
    for (const bucket of map.values()) bucket.sort((left, right) => left.kind === right.kind ? left.name.localeCompare(right.name, "zh-CN") : left.kind === "directory" ? -1 : 1);
    return map;
  }, [scopeNodes, scopeNodeSet]);
  const ancestors = useMemo(() => {
    const byUri = new Map(scopeNodes.map(node => [node.uri, node]));
    return new Map(scopeNodes.map(node => {
      const parents = new Set<string>();
      let parent = node.parent_uri;
      while (parent && byUri.has(parent) && parent !== node.uri && !parents.has(parent)) {
        parents.add(parent);
        parent = byUri.get(parent)?.parent_uri;
      }
      return [node.uri, parents];
    }));
  }, [scopeNodes]);
  const subtrees = useMemo(() => {
    const map = new Map(scopeNodes.map(node => [node.uri, [node.uri]]));
    for (const node of scopeNodes)
      for (const parent of ancestors.get(node.uri) ?? []) map.get(parent)?.push(node.uri);
    return map;
  }, [scopeNodes, ancestors]);
  const selectedSet = useMemo(() => new Set(draftUris), [draftUris]);
  // Submit only the top selected folders; their descendants are already in scope.
  const appliedUris = draftUris.filter(uri => !Array.from(ancestors.get(uri) ?? []).some(parent => selectedSet.has(parent)));
  const flatRows = useMemo(() => {
    const rows: Array<{ node: KnowledgeResourceNode; depth: number }> = [];
    const query = searchTerm.trim().toLocaleLowerCase();
    const walk = (parent: string, depth: number) => {
      for (const node of children.get(parent) ?? []) {
        rows.push({ node, depth });
        if (query || expanded.has(node.uri)) walk(node.uri, depth + 1);
      }
    };
    walk("", 0);
    return query ? rows.filter(({ node }) => `${node.name} ${node.uri}`.toLocaleLowerCase().includes(query)) : rows;
  }, [children, expanded, searchTerm]);

  useLayoutEffect(() => {
    if (!open) return;
    setDraftUris(Array.from(new Set(selectedUris.flatMap(uri => subtrees.get(uri) ?? []))));
    setSearchTerm("");
    const initial = new Set<string>();
    for (const uri of selectedUris) {
      let node = scopeNodes.find(item => item.uri === uri);
      while (node?.parent_uri && scopeNodeSet.has(node.parent_uri)) {
        initial.add(node.parent_uri);
        node = scopeNodes.find(item => item.uri === node!.parent_uri);
      }
    }
    for (const root of children.get("") ?? []) initial.add(root.uri);
    setExpanded(initial);
  }, [open, selectedUris, scopeNodes, scopeNodeSet, children, subtrees]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) onCancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape, true); };
  }, [mobile, onCancel, open]);

  if (!open && mobile) return null;

  const toggleDraft = (uri: string) => setDraftUris(current => {
    const subtree = new Set(subtrees.get(uri) ?? [uri]);
    if (!current.includes(uri)) return Array.from(new Set([...current, ...subtree]));
    // Removing a child also removes covering ancestors, so it stays excluded on submit.
    const parents = ancestors.get(uri);
    return current.filter(item => !subtree.has(item) && !parents?.has(item));
  });
  const toggleExpanded = (uri: string) => setExpanded(current => {
    const next = new Set(current);
    if (next.has(uri)) next.delete(uri); else next.add(uri);
    return next;
  });
  const body = (
    <div ref={panelRef} role="dialog" aria-label="选择知识目录" aria-modal={mobile || undefined} className={mobile ? "flex max-h-[82dvh] w-full flex-col rounded-t-3xl bg-white p-4 shadow-2xl" : "absolute bottom-10 right-0 z-40 w-[360px] rounded-2xl border border-slate-200 bg-white p-3 shadow-[0_18px_42px_rgba(15,23,42,0.2)]"}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-sm font-semibold text-slate-900">知识目录</p><p className="mt-0.5 text-[11px] text-slate-500">可多选目录或文件，确定后才应用到本轮聊天</p></div>
        <span className="shrink-0 rounded-full bg-amber-50 px-2 py-1 text-[11px] text-amber-800">已选 {appliedUris.length}</span>
      </div>
      <label className="relative mt-3 block"><Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" /><input value={searchTerm} onChange={event => setSearchTerm(event.target.value)} placeholder="搜索目录" aria-label="搜索知识目录" onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2 text-xs outline-none focus:border-blue-300 focus:bg-white" /></label>
      <div className="mt-2 min-h-0 max-h-[52dvh] flex-1 overflow-y-auto rounded-xl border border-slate-100 bg-slate-50/60 p-1">
        {flatRows.length === 0 ? <p className="px-3 py-8 text-center text-xs text-slate-500">暂无可用知识目录或文件</p> : flatRows.map(({ node, depth }) => {
          const hasChildren = (children.get(node.uri)?.length ?? 0) > 0;
          const checked = selectedSet.has(node.uri);
          const mixed = !checked && (subtrees.get(node.uri) ?? []).some(uri => selectedSet.has(uri));
          return <div key={node.uri} className="flex items-center gap-1 rounded-lg px-1 py-1 hover:bg-white" style={{ paddingLeft: `${4 + depth * 16}px` }}>
            <button type="button" onClick={() => hasChildren && toggleExpanded(node.uri)} className={`grid h-6 w-6 shrink-0 place-items-center rounded text-slate-400 ${hasChildren ? "hover:bg-slate-100" : "invisible"}`} aria-label={expanded.has(node.uri) ? "收起目录" : "展开目录"}>{expanded.has(node.uri) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 text-xs text-slate-700"><input type="checkbox" checked={checked} ref={element => { if (element) element.indeterminate = mixed; }} aria-checked={mixed ? "mixed" : checked} onChange={() => toggleDraft(node.uri)} className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500" /><span className="shrink-0 text-slate-400">{node.kind === "file" ? <FileText size={13} /> : <FolderSearch size={13} />}</span><span title={node.name} className="min-w-0 truncate">{node.name}</span></label>
          </div>;
        })}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-3"><button type="button" onClick={() => setDraftUris([])} className="text-xs text-slate-500 hover:text-slate-800">清空</button><div className="flex gap-2"><button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50">取消</button><button type="button" onClick={() => onApply(appliedUris)} className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700">确定</button></div></div>
    </div>
  );

  if (mobile) return createPortal(<div className="fixed inset-0 z-[160] flex items-end bg-slate-950/55 lg:hidden" onMouseDown={onCancel}><div className="w-full" onMouseDown={event => event.stopPropagation()}>{body}</div></div>, document.body);
  return <div className="relative"><button ref={triggerRef} type="button" disabled={disabled} onClick={onOpen} className={`inline-flex h-8 max-w-[180px] items-center gap-1.5 rounded-lg border px-2 text-[12px] transition ${selectedUris.length > 0 ? "border-amber-200 bg-amber-50 text-amber-800" : "border-transparent text-slate-600 hover:border-slate-200 hover:bg-slate-50"} disabled:cursor-not-allowed disabled:text-slate-400`} aria-haspopup="dialog" aria-expanded={open}><FolderSearch size={15} className="shrink-0" /><span className="truncate">{selectedUris.length > 0 ? `知识目录 · ${selectedUris.length}` : "知识目录"}</span><ChevronDown size={14} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} /></button>{open && body}</div>;
}

type MobileOption = {
  id: string;
  label: string;
  description?: string;
  badge?: string;
};

function MobileOptionSheet({ open, title, items, selectedId, onClose, onSelect }: { open: boolean; title: string; items: MobileOption[]; selectedId: string; onClose: () => void; onSelect: (id: string) => void }) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[160] flex items-end bg-slate-950/55 backdrop-blur-[2px] lg:hidden" role="presentation" onMouseDown={onClose}>
      <section className="max-h-[78dvh] w-full overflow-y-auto rounded-t-[30px] bg-white px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2 shadow-[0_-18px_55px_rgba(15,23,42,0.28)]" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}>
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-slate-200" />
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-slate-400 hover:bg-slate-100" aria-label={`关闭${title}`}>
            <X size={19} />
          </button>
        </div>
        <div className="divide-y divide-slate-100">
          {items.map((item) => (
            <button key={item.id || "default"} type="button" onClick={() => onSelect(item.id)} className={`flex min-h-[72px] w-full items-center gap-3 py-3 text-left ${selectedId === item.id ? "text-blue-700" : "text-slate-800"}`}>
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl text-sm font-bold ${selectedId === item.id ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"}`}>{item.label.slice(0, 1).toUpperCase()}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <strong className="truncate text-[15px]">{item.label}</strong>
                  {item.badge && <em className="rounded-md bg-violet-100 px-1.5 py-0.5 text-[10px] not-italic font-semibold text-violet-700">{item.badge}</em>}
                </span>
                {item.description && <small className="mt-1 block truncate text-[11px] font-normal text-slate-500">{item.description}</small>}
              </span>
              {selectedId === item.id && <Check size={22} className="shrink-0 text-emerald-500" />}
            </button>
          ))}
        </div>
      </section>
    </div>,
    document.body,
  );
}

function ContextMultiSelect({ icon, label, items, selectedIds, open, disabled, searchable = false, emptyText, onToggleOpen, onToggle }: { icon: ReactNode; label: string; items: ContextPickerItem[]; selectedIds: string[]; open: boolean; disabled?: boolean; searchable?: boolean; emptyText: string; onToggleOpen: () => void; onToggle: (id: string) => void }) {
  const [searchTerm, setSearchTerm] = useState("");
  const uniqueItems = useMemo(() => {
    const seen = new Set<string>();
    return items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [items]);
  const visibleItems = useMemo(() => {
    const term = searchTerm.trim().toLocaleLowerCase();
    if (!term) return uniqueItems;
    return uniqueItems.filter((item) => matchesChatProjectSearch(item, term));
  }, [searchTerm, uniqueItems]);
  const selectedLabel = selectedIds.length === 0 ? label : selectedIds.length === 1 ? (uniqueItems.find((item) => item.id === selectedIds[0])?.label ?? label) : `${label} · ${selectedIds.length}`;

  return (
    <div className="relative">
      <button type="button" disabled={disabled} onClick={onToggleOpen} className="inline-flex h-8 max-w-[164px] items-center gap-1.5 rounded-lg border border-transparent px-2 text-[12px] text-slate-600 transition hover:border-slate-200 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400" aria-haspopup="listbox" aria-expanded={open} title={selectedIds.length > 0 ? selectedIds.join(", ") : label}>
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size={14} className={`ml-auto shrink-0 text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute bottom-10 right-0 z-30 w-[290px] overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_42px_rgba(15,23,42,0.18)]">
          <div className="flex items-center justify-between px-2.5 py-2 text-[11px] font-semibold text-zinc-500">
            <span>{label}</span>
            <span>{selectedIds.length}</span>
          </div>
          {searchable && (
            <label className="relative mx-1 mb-1.5 block">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-zinc-400" />
              <input
                autoFocus
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                onPointerDown={(event) => event.stopPropagation()}
                placeholder="搜索项目名称或路径"
                aria-label="搜索项目名称或路径"
                className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 pl-8 pr-2 text-[12px] font-normal text-zinc-700 outline-none transition placeholder:text-zinc-400 focus:border-blue-300 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </label>
          )}
          <div className="max-h-56 overflow-y-auto">
            {uniqueItems.length === 0 ? (
              <p className="px-2.5 py-4 text-center text-[12px] leading-5 text-zinc-500">{emptyText}</p>
            ) : visibleItems.length === 0 ? (
              <p className="px-2.5 py-4 text-center text-[12px] leading-5 text-zinc-500">没有匹配的项目</p>
            ) : (
              visibleItems.map((item) => {
                const selected = selectedIds.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onPointerDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onToggle(item.id);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${selected ? "bg-blue-50 text-blue-950" : "hover:bg-zinc-50"}`}
                  >
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${selected ? "border-blue-600 bg-blue-600 text-white" : "border-zinc-300 bg-white"}`}>{selected && <Check size={11} strokeWidth={3} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium">{item.label}</span>
                      {item.description && <span className="mt-0.5 block truncate text-[10px] text-zinc-500">{item.description}</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function toggleSelection(items: string[], value: string) {
  return items.includes(value) ? items.filter((item) => item !== value) : [...items, value];
}

function EmptyState({ title }: { title: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center pb-8 pt-6 text-center sm:pb-14">
      <div className="relative rounded-3xl border border-slate-200 bg-white/80 px-8 py-8 shadow-[0_18px_48px_rgba(15,23,42,0.06)] sm:px-14">
        <div className="mx-auto mb-5 grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-500 text-white shadow-lg shadow-blue-200">
          <Sparkles size={23} strokeWidth={1.8} />
        </div>
        <p className="mb-2 text-[11px] font-semibold tracking-[0.18em] text-blue-600">KUNBUDDY WORKSPACE</p>
        <h2 className="font-serif text-[30px] font-semibold tracking-normal text-slate-950 sm:text-[40px]">{title}</h2>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-500">选择项目后，AI 会基于该项目下已登记的代码库协助你阅读、分析和修改代码。</p>
      </div>
    </div>
  );
}

function copyPlainText(value: string) {
  const plainText = value
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/(^|\n)#{1,6}\s+/g, "$1")
    .replace(/(^|\n)\s*(?:[-*+]\s+|\d+[.)]\s+)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\r\n/g, "\n")
    .trim();
  return navigator.clipboard?.writeText(plainText);
}

export const MessageBubble = memo(function MessageBubble({ reading, message, onWorkbook, team, incoming, replyHeader, emptyReply, onRetry, onDismissFailure, onOpenCodeFile, onOpenCodeFileReference, onOpenProjectMarkdownDocument, onOpenKnowledgeChapter, scopedKnowledgeChapters, onPreviewImage, projectId, showDebugTrace, onOpenDiagnostics, onOpenPrototype }: {
  reading?: boolean;
  team?: boolean;
  incoming?: boolean;
  replyHeader?: React.ReactNode;
  emptyReply?: string;
  onWorkbook?: (attachment: ChatFileAttachment) => void;
  onOpenPrototype?: (output: ChatPrototypeOutput) => void;
  message: ChatMessage;
  onRetry?: () => void;
  onDismissFailure?: () => void;
  onOpenCodeFile?: (reference: ChatCodeFileReference) => void;
  onOpenCodeFileReference?: (reference: string) => Promise<void>;
  onOpenProjectMarkdownDocument?: (fileName: string) => void;
  onOpenKnowledgeChapter?: (chapter: KnowledgeChapterReference) => void;
  scopedKnowledgeChapters?: ReadonlyMap<string, KnowledgeChapterReference | null>;
  onPreviewImage?: (attachment: ChatImagePreview) => void;
  projectId: number | null;
  showDebugTrace?: boolean;
  onOpenDiagnostics?: () => void;
}) {
  const { t } = useI18n();
  const isUser = message.role === "user";
  const prototypeOutputs = useMemo(() => !isUser && (!message.status || message.status === "done") ? chatPrototypeOutputs([message]) : [], [isUser, message.content, message.status, message.id]);
  const canCopy = Boolean(message.content.trim());
  const contentRef = useRef<HTMLDivElement | null>(null);
  const selectionMenuRef = useRef<HTMLDivElement | null>(null);
  const selectionRangeRef = useRef<Range | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{ text: string; top: number; left: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const timestamp = message.status !== "streaming" && message.timestamp !== undefined && Number.isFinite(message.timestamp) ? new Date(message.timestamp) : null;
  const runState = !isUser && !replyHeader ? chatRunState(message) : null;
  const quietSeconds = message.streamHealth === "quiet" && message.lastEventAt && message.observedAt
    ? Math.max(1, Math.round((message.observedAt - message.lastEventAt) / 1000))
    : 0;

  useEffect(() => {
    if (!selectionMenu) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && selectionMenuRef.current?.contains(event.target)) return;
      setSelectionMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", dismiss); };
  }, [selectionMenu]);

  function showSelectionCopyMenu(event: React.MouseEvent<HTMLDivElement>) {
    // 会话消息区域使用自己的右键菜单，避免浏览器原生菜单打断拖选。
    event.preventDefault();
    const selection = window.getSelection();
    const text = selection?.toString().trim() ?? "";
    if (!text || !selection?.rangeCount || !contentRef.current?.contains(selection.anchorNode)) {
      selectionRangeRef.current = null;
      setSelectionMenu(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    selectionRangeRef.current = range.cloneRange();
    setCopied(false);
    setSelectionMenu({ text, top: Math.min(window.innerHeight - 48, Math.max(8, event.clientY)), left: Math.min(window.innerWidth - 176, Math.max(8, event.clientX)) });
  }

  async function copySelection() {
    if (!selectionMenu) return;
    await navigator.clipboard?.writeText(selectionMenu.text);
    // 复制按钮不获取焦点，复制完成后仍显示原来的蓝色选区。
    requestAnimationFrame(() => {
      const range = selectionRangeRef.current;
      const selection = window.getSelection();
      if (!range || !selection || !contentRef.current?.contains(range.commonAncestorContainer)) return;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    setCopied(true);
    window.setTimeout(() => setSelectionMenu(null), 900);
  }

  return (
    <article className={`group/message flex ${isUser && !incoming ? "justify-end" : "justify-start"}`}>
      <div className={team && isUser ? "min-w-0 max-w-[88%] rounded-xl px-3.5 py-2.5 text-sm text-slate-800 [&_p]:my-0 " + (incoming ? "rounded-tl-sm bg-slate-100" : "rounded-tr-sm bg-blue-100") :
        incoming ? "max-w-[88%] rounded-2xl border bg-white px-4 py-3 text-sm text-slate-800" : isUser ? "max-w-[82%] rounded-2xl bg-blue-600 px-4 py-3 text-[13px] leading-6 text-white" : "w-full max-w-[860px] text-zinc-900"}>
        {!isUser && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-[12px] text-zinc-500">
            {replyHeader}
            {runState && <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 font-semibold ${runState.tone}`}><span className={`h-1.5 w-1.5 rounded-full ${runState.dot}`} />{runState.label}{onDismissFailure && <button type="button" onClick={onDismissFailure} className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-rose-100 focus-visible:outline focus-visible:outline-2" aria-label="移除失败回复" title="移除失败回复并取消自动查询"><X size={12} aria-hidden="true" /></button>}</span>}
            {message.elapsedSeconds ? <span>- {message.elapsedSeconds}s</span> : null}
            {message.iteration ? <span>- round {message.iteration}</span> : null}
            {message.totalTokens ? <span>- {formatCompactNumber(message.totalTokens)} tokens</span> : null}
            {message.llmCalls || message.toolCalls ? <span>- {(message.llmCalls ?? 0) + (message.toolCalls ?? 0)} calls</span> : null}
          </div>
        )}
        {!isUser && message.status === "streaming" && message.streamHealth === "quiet" && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12px] text-amber-900">
            <div>
              <p className="font-semibold">已 {quietSeconds} 秒未收到新的执行事件</p>
              <p className="mt-0.5 leading-5 text-amber-700">{message.connectionHeartbeat
                ? "连接已收到服务器心跳，正在等待模型或工具返回。连接丢失时会查询原命令。"
                : "连接尚未返回完成或中断状态。连续 6 分钟无响应后会尝试查询原命令。"}</p>
              {message.trace?.length ? <p className="mt-1 max-w-2xl truncate text-[11px] text-amber-700" title={message.trace.at(-1)}>最后事件：{message.trace.at(-1)}</p> : null}
            </div>
            <button type="button" onClick={onOpenDiagnostics} className="shrink-0 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-medium text-amber-800 hover:bg-amber-100">诊断记录</button>
          </div>
        )}
        {isUser ? (
          <>
            <div className="whitespace-pre-wrap break-words">
              {message.skillInvocations && message.skillInvocations.length > 0 && <span className="mb-1 block text-[11px] opacity-75">技能：{message.skillInvocations.map(skill => `/${skill.id}`).join(" · ")}</span>}
              {incoming || team ? <MarkdownMessage content={message.content}/> : <InlineReferenceText value={message.content} />}
            </div>
            {message.attachments && message.attachments.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {message.attachments.map((attachment, index) => (
                  <button key={attachment.id} type="button" onClick={() => onPreviewImage?.(attachment)} className="relative cursor-zoom-in rounded-lg focus:outline-none focus:ring-2 focus:ring-white/80" aria-label={`放大 ${attachment.file_name}`}>
                    <img src={attachment.previewUrl} alt={attachment.file_name} loading="lazy" decoding="async" className={reading ? "h-24 w-20 rounded-lg border border-white/30 bg-white object-contain" : "h-24 max-w-48 rounded-lg border border-white/30 object-cover"} />
                    {reading && <span className="absolute bottom-1 left-1 rounded bg-slate-900/75 px-1.5 py-0.5 text-[10px] text-white">{index + 1}</span>}
                  </button>
                ))}
              </div>
            )}
            {message.documentAttachments && message.documentAttachments.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {message.documentAttachments.map((attachment) => (
                  <span key={attachment.id} className={"inline-flex max-w-full items-center gap-1 rounded-md px-2 py-1 text-[11px] " + (incoming || team ? "bg-white/80 text-slate-700" : "bg-white/15 text-white")}>
                    <FileText size={12} className="shrink-0" />
                    {onWorkbook && isChatWorkbook(attachment.file_name) ? (
                      <button type="button" title="在右侧预览工作簿" onClick={() => onWorkbook(attachment)} className="inline-flex min-w-0 items-center gap-1 hover:underline">
                        <span className="max-w-44 truncate">{attachment.file_name}</span><span>预览表格</span>
                      </button>
                    ) : <span className="max-w-44 truncate">{attachment.file_name}</span>}
                    {isOriginalFile(attachment) && onWorkbook
                      ? <a className="opacity-90 hover:underline" download={attachment.file_name} href={myChatUploadContentUrl(attachment.id)}>下载原件</a>
                      : <span className="opacity-75">{isOriginalFile(attachment) ? "原件" : attachment.extraction_status === "ready" ? "文本提取" : "需转换"}</span>}
                  </span>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
          {onOpenPrototype && prototypeOutputs.map(output => <button key={output.id} type="button" onClick={() => onOpenPrototype(output)} className="mb-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-700">{output.name} · 预览与调整原型 / PSD</button>)}
          <div ref={contentRef} onContextMenu={showSelectionCopyMenu} className="min-w-0 select-text rounded-2xl border border-[var(--border)] bg-white px-5 py-4 text-[14px] shadow-sm">{message.content ? <MarkdownMessage reading={reading} streaming={message.status === "streaming"} content={humanizeInlineReferenceTokens(message.content)} projectId={projectId} onOpenCodeFile={onOpenCodeFileReference} onOpenProjectMarkdownDocument={onOpenProjectMarkdownDocument} onOpenKnowledgeChapter={onOpenKnowledgeChapter} scopedKnowledgeChapters={scopedKnowledgeChapters} /> : <div className="text-zinc-400">{emptyReply ?? (message.status === "stopped" ? "本次执行已由你停止。" : message.status === "error" ? "本次执行未完成，请查看运行日志后重试。" : t("chat.thinking"))}</div>}</div>
          </>
        )}
        {!isUser && (showDebugTrace || message.status === "error") && message.debugTrace && message.debugTrace.length > 0 && <DebugTraceTimeline events={message.debugTrace} />}
        {!isUser && ((message.trace && message.trace.length > 0) || message.thinking) && (
          <details className="mt-3 rounded-lg border border-zinc-200 bg-white p-2 text-[11px] text-zinc-500" open={!message.content || message.streamHealth === "quiet" || (!!replyHeader && message.status === "streaming")}>
            <summary className="cursor-pointer select-none font-medium">{message.status === "streaming" ? t("chat.traceLive") : t("chat.traceHistory")}</summary>
            {message.trace && message.trace.length > 0 && (
              <div className="mt-2 space-y-1 border-l border-zinc-200 pl-3">
                {message.trace.slice(-12).map((item, index) => (
                  <div key={`${index}-${item}`} className="leading-5">
                    {item}
                  </div>
                ))}
              </div>
            )}
            {message.thinking && <div className="mt-2 whitespace-pre-wrap break-words border-t border-zinc-100 pt-2 leading-5">{message.thinking}</div>}
          </details>
        )}
        {!isUser && (message.model || timestamp) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
            {message.model && (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <UserRound size={12} className="shrink-0" />
                <span className="min-w-0 break-words">{message.model}</span>
              </span>
            )}
            {timestamp && (
              <time dateTime={timestamp.toISOString()} title="消息时间（北京时间 UTC+8）" className="whitespace-nowrap tabular-nums text-zinc-400 opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
                {chatMessageTimeFormatter.format(timestamp)}
              </time>
            )}
          </div>
        )}
        {!isUser && onOpenCodeFile && message.citations && message.citations.length > 0 && (
          <div className="mt-3 space-y-2 border-t border-zinc-200 pt-3">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-zinc-600">
              <BookOpen size={13} />
              {t("chat.citations")}
            </div>
            {message.citations.slice(0, 5).map((citation, index) => (
              <CitationItem key={`${index}-${citation.score ?? "score"}`} citation={citation} index={index + 1} onOpenCodeFile={onOpenCodeFile} />
            ))}
          </div>
        )}
        {!isUser && (
          <div className="mt-3 flex items-center gap-1 text-zinc-500">
            {onOpenDiagnostics && <button type="button" onClick={onOpenDiagnostics} className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-amber-50 hover:text-amber-700" aria-label="查看诊断日志" title="查看诊断日志">
              <Activity size={14} />
            </button>}
            {canCopy && (
              <button type="button" onClick={() => void copyPlainText(message.content)} className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-zinc-100" aria-label="复制纯文本" title="复制纯文本">
                <Copy size={14} />
              </button>
            )}
            {onRetry && (
              <button type="button" onClick={onRetry} className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-zinc-100" aria-label={String(t("common.retry"))}>
                <RefreshCw size={14} />
              </button>
            )}
          </div>
        )}
      </div>
      {selectionMenu && <div ref={selectionMenuRef} style={{ top: selectionMenu.top, left: selectionMenu.left }} className="fixed z-[90] rounded-lg border border-slate-700 bg-slate-900 p-1 shadow-lg"><button type="button" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }} onClick={() => void copySelection()} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-white hover:bg-slate-700">{copied ? <Check size={14}/> : <Copy size={14}/>} {copied ? "已复制" : "复制所选内容"}</button></div>}
    </article>
  );
}, (previous, next) => previous.message === next.message && previous.reading === next.reading && previous.projectId === next.projectId &&
  previous.team === next.team && previous.incoming === next.incoming && previous.replyHeader === next.replyHeader && previous.emptyReply === next.emptyReply &&
  Boolean(previous.onRetry) === Boolean(next.onRetry) &&
  previous.showDebugTrace === next.showDebugTrace && previous.scopedKnowledgeChapters === next.scopedKnowledgeChapters);

function chatRunState(message: ChatMessage): { label: string; tone: string; dot: string } {
  if (message.status === "streaming") {
    if (message.streamHealth === "quiet") return { label: "执行中 · 等待新事件", tone: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500 animate-pulse" };
    if (message.lastEventType === "delivery_accepted") return { label: "已接收 · 等待执行", tone: "border-blue-200 bg-blue-50 text-blue-700", dot: "bg-blue-500" };
    if (message.lastEventType === "delivery_started") return { label: "已开始 · 正在准备上下文", tone: "border-blue-200 bg-blue-50 text-blue-700", dot: "bg-blue-500 animate-pulse" };
    if (message.streamHealth === "connecting") return { label: message.agent === "codex" ? "正在连接 Codex" : "正在连接模型", tone: "border-blue-200 bg-blue-50 text-blue-700", dot: "bg-blue-500 animate-pulse" };
    if (message.lastEventType === "tool_result") return { label: "步骤已完成 · 正在继续处理", tone: "border-violet-200 bg-violet-50 text-violet-700", dot: "bg-violet-500 animate-pulse" };
    return { label: message.agent === "codex" ? "Codex 正在执行" : "模型正在执行", tone: "border-blue-200 bg-blue-50 text-blue-700", dot: "bg-blue-500 animate-pulse" };
  }
  if (message.status === "stopped") return { label: "已由你中断", tone: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500" };
  if (message.status === "error") {
    const reason = message.streamTerminalReason;
    const label = reason === "idle_timeout" ? "等待事件超时" : reason === "transport_error" ? "连接中断" : reason === "result_unknown" ? "执行结果待确认" : "执行失败";
    return { label, tone: "border-rose-200 bg-rose-50 text-rose-700", dot: "bg-rose-500" };
  }
  if (message.modificationStatus === "completed_changed") return { label: "正常完成 · 已修改文件", tone: "border-emerald-200 bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" };
  if (message.modificationStatus === "completed_no_change") return { label: "正常完成 · 未修改文件", tone: "border-emerald-200 bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" };
  return { label: "正常完成", tone: "border-emerald-200 bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" };
}

function DebugTraceTimeline({ events }: { events: ChatDebugTraceEvent[] }) {
  const latestByStage = new Map<string, ChatDebugTraceEvent>();
  for (const event of events) latestByStage.set(event.stage, event);
  return (
    <details className="mt-3 rounded-lg border border-amber-200 bg-amber-50/50 p-2 text-[11px] text-slate-600" open>
      <summary className="cursor-pointer select-none font-medium text-amber-900">诊断时间线（仅当前请求）</summary>
      <div className="mt-2 space-y-1 border-l border-amber-200 pl-3">
        {[...latestByStage.values()].map((event) => (
          <div key={`${event.trace_id}-${event.stage}`} className="flex flex-wrap items-center gap-x-2 leading-5">
            <span className={event.status === "failed" ? "text-rose-700" : event.status === "cancelled" ? "text-amber-700" : "text-slate-700"}>{debugStageLabel(event.stage)}</span>
            <span className="tabular-nums text-slate-500">
              {event.elapsed_ms}ms
              {event.duration_ms == null ? "" : `（${event.duration_ms}ms）`}
            </span>
            <span className="text-slate-400">
              {event.provider} / {event.transport}
            </span>
            {event.error_code && <span className="text-rose-600">{event.error_code}</span>}
            <CodexDiagnosticDetails event={event}/>
          </div>
        ))}
      </div>
    </details>
  );
}

const CODEX_DIAGNOSTIC_LABELS: Record<string, string> = {
  model: "模型", profile: "Profile", model_override: "实际 model id / 覆盖", reasoning: "推理等级", sandbox: "执行权限",
  config_home_source: "配置目录来源", base_config_exists: "主配置存在", profile_config_exists: "独立 Profile 文件存在",
  image_count: "图片数量", resume_selected: "续接旧 CLI 会话", pid: "进程 PID", exit_code: "退出码",
  stdout_lines: "CLI 输出行数", stderr_characters: "标准错误字符数", native_error: "系统错误码",
  exception_type: "异常类型", exception_hresult: "异常 HResult",
};

function CodexDiagnosticDetails({ event }: { event: ChatDebugTraceEvent }) {
  if (!event.diagnostic_id) return null;
  const details = Object.entries(event.details ?? {}).filter(([key]) => key in CODEX_DIAGNOSTIC_LABELS);
  return <div className="w-full min-w-0">
    {event.message && <p className={event.status === "failed" ? "text-rose-700" : "text-amber-800"}>{event.message}</p>}
    <details className="rounded border border-slate-200 bg-white/80 px-2 py-1" open={event.status === "failed"}>
      <summary className="cursor-pointer text-slate-600">{event.status === "failed" ? "失败详情" : "运行详情"}</summary>
      <p className="mt-1 break-all text-slate-500">诊断编号：<code>{event.diagnostic_id}</code></p>
      {details.length > 0 && <dl className="my-1 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-1">{details.map(([key, value]) => <div key={key} className="contents"><dt className="text-slate-500">{CODEX_DIAGNOSTIC_LABELS[key]}</dt><dd className="break-all text-slate-700">{value}</dd></div>)}</dl>}
      <button type="button" onClick={() => void copyPlainText(JSON.stringify({ diagnostic_id: event.diagnostic_id, stage: event.stage, error_code: event.error_code, message: event.message, details: Object.fromEntries(details) }, null, 2))} className="mt-1 rounded border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50">复制诊断信息</button>
    </details>
  </div>;
}

function debugStageLabel(stage: string) {
  const labels: Record<string, string> = {
    codex_model_resolution: "模型配置校验",
    codex_workspace: "项目工作目录",
    codex_session_acquire: "会话并发检查",
    codex_attachments: "附件准备",
    codex_session_resume: "CLI 会话续接",
    codex_cli_resolve: "CLI 路径定位",
    codex_profile_config: "Profile 配置定位",
    codex_process_start: "CLI 进程启动",
    codex_stdin: "写入 CLI 请求",
    codex_cli_output: "读取 CLI 输出",
    codex_cli_notice: "CLI 提示",
    codex_cli_exit: "CLI 退出校验",
    codex_session_save: "保存 CLI 会话",
    codex_app_server_start: "app-server 准备",
    codex_app_server_turn: "app-server 调用",
    codex_request_context: "请求上下文准备",
    codex_delivery_admission: "会话投递与鉴权",
    codex_command_registration: "命令登记与恢复",
    codex_turn_preparation: "附件、项目上下文与提问写入",
    codex_memory_context: "构建会话记忆上下文",
    codex_turn_dispatch: "模型路由与调用",
    codex_turn_persistence: "保存回复与结束会话轮次",
    codex_result: "返回模型结果",
    codex_completed: "Codex 执行完成",
    codex_cancelled: "Codex 执行取消",
    browser_submit: "浏览器提交",
    browser_delivery_accepted: "浏览器收到回执",
    browser_first_content: "浏览器收到首段正文",
    browser_done: "浏览器收到模型最终输出",
    browser_completed: "浏览器收到保存完成确认",
    delivery_probe_accepted: "投递已落库",
    delivery_probe_started: "任务已开始",
    delivery_probe_first_content: "首段正文已落库",
    delivery_probe_provider_done: "模型最终输出已落库",
    backend_received: "后端接收",
    auth_session_context: "鉴权与上下文",
    request_started: "请求开始",
    provider_request_started: "模型请求",
    first_stream_event: "首个流事件",
    provider_completed: "模型完成",
    persistence: "写入会话",
    frontend_push: "推送前端",
    request_completed: "请求结束",
  };
  return labels[stage] ?? "诊断阶段";
}

function ChatDiagnosticsDialog({ traces, runs, loading, onClose }: { traces: ChatDebugTraceRecord[]; runs: AgentRunSummary[]; loading: boolean; onClose: () => void }) {
  const [selectedRun, setSelectedRun] = useState<AgentRunDetail | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [runError, setRunError] = useState("");

  function openRun(runId: string) {
    setRunLoading(true); setRunError("");
    void getAgentRun(runId).then(setSelectedRun).catch((error) => setRunError(error instanceof Error ? error.message : "运行详情读取失败。" )).finally(() => setRunLoading(false));
  }

  function cancelRun(runId: string) {
    setRunError("");
    void cancelAgentRun(runId).then(() => openRun(runId)).catch((error) => setRunError(error instanceof Error ? error.message : "取消运行失败。"));
  }
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" role="presentation" onMouseDown={onClose}>
      <section className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" role="dialog" aria-modal="true" aria-label="聊天诊断日志" onMouseDown={(event) => event.stopPropagation()}>
        <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-amber-50 text-amber-700">
            <Activity size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-slate-900">聊天诊断日志</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">保存阶段、错误分类和必要运行参数，不记录聊天正文或认证信息，默认保留 7 天。</p>
          </div>
          <button type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="关闭诊断日志">
            <X size={17} />
          </button>
        </header>
        <div className="workspace-scroll min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 size={16} className="animate-spin" />
              正在读取诊断日志…
            </div>
          ) : traces.length === 0 && runs.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">当前会话没有诊断记录。Codex 基础诊断默认保存，请复现一次问题后查看。</p>
          ) : (
            <div className="space-y-5">
              {runs.length > 0 && <section>
                <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-semibold text-slate-800">Agent 运行记录</h3><span className="text-[10px] text-slate-400">持久化事件账本</span></div>
                <div className="space-y-2">
                  {runs.map((run) => <button key={run.run_id} type="button" onClick={() => openRun(run.run_id)} className="block w-full rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-blue-300 hover:shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-800">{new Date(run.created_at).toLocaleString("zh-CN")}</span><RunStatusBadge status={run.status} /></div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500"><span>{run.runtime_kind} / {run.model_id || "auto"}</span><span>{run.total_tokens.toLocaleString()} Token</span><span>{run.tool_calls} 次工具</span><span>{run.file_changes} 个文件变更</span><span>{Math.max(0, new Date(run.updated_at).getTime() - new Date(run.created_at).getTime())}ms</span></div>
                    {run.error_code && <p className="mt-1 text-[11px] text-rose-600">{run.error_code}</p>}
                  </button>)}
                </div>
              </section>}
              {traces.length > 0 && <div className="border-t border-slate-100 pt-4"><h3 className="mb-2 text-xs font-semibold text-slate-800">网络与请求耗时</h3>
              {traces.map((trace) => (
                <section key={trace.trace_id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">{new Date(trace.created_at).toLocaleString("zh-CN")}</span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-slate-500">
                      {trace.provider} / {trace.transport}
                    </span>
                  </div>
                  <div className="space-y-1 border-l border-slate-200 pl-3">
                    {trace.events.map((event, index) => (
                      <div key={`${event.stage}-${index}`} className="flex flex-wrap items-center gap-x-2 text-[11px] leading-5">
                        <span className={event.status === "failed" ? "text-rose-700" : event.status === "cancelled" ? "text-amber-700" : "text-slate-700"}>{debugStageLabel(event.stage)}</span>
                        <span className="tabular-nums text-slate-500">
                          {event.elapsed_ms}ms
                          {event.duration_ms == null ? "" : `（${event.duration_ms}ms）`}
                        </span>
                        {event.error_code && <span className="text-rose-600">{event.error_code}</span>}
            <CodexDiagnosticDetails event={event}/>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
              </div>}
            </div>
          )}
        </div>
      </section>
      {(runLoading || selectedRun || runError) && <div className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-slate-950/25 p-5" onMouseDown={() => { setSelectedRun(null); setRunError(""); }}>
        <section className="workspace-scroll max-h-[68vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-4 shadow-xl" onMouseDown={(event) => event.stopPropagation()}>
          {runLoading ? <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" />加载运行事件…</div> : runError ? <p className="text-sm text-rose-600">{runError}</p> : selectedRun && <>
            <div className="mb-3 flex items-center justify-between"><div><h3 className="text-sm font-semibold text-slate-900">运行时间线</h3><p className="mt-1 font-mono text-[10px] text-slate-400">{selectedRun.run.run_id}</p></div><div className="flex items-center gap-2">{["queued", "starting", "running", "waitingapproval", "waitinginput"].includes(selectedRun.run.status) && <button type="button" onClick={() => cancelRun(selectedRun.run.run_id)} className="rounded-lg bg-rose-50 px-2 py-1 text-[11px] text-rose-700">取消运行</button>}<button type="button" onClick={() => setSelectedRun(null)} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100"><X size={16} /></button></div></div>
            <div className="space-y-2 border-l border-slate-200 pl-3">{selectedRun.events.map((event) => <div key={event.sequence} className="relative text-[11px]"><span className="absolute -left-[17px] top-1.5 h-2 w-2 rounded-full bg-blue-400"/><div className="flex flex-wrap gap-2"><span className="font-medium text-slate-700">{event.event_type}</span><span className="tabular-nums text-slate-400">#{event.sequence} · {new Date(event.created_at).toLocaleTimeString("zh-CN")}</span>{event.status && <RunStatusBadge status={event.status}/>}</div>{event.content_preview && <p className="mt-1 whitespace-pre-wrap text-slate-500">{event.content_preview}</p>}{Object.keys(event.metadata).length > 0 && <p className="mt-1 break-all font-mono text-[10px] text-slate-400">{JSON.stringify(event.metadata)}</p>}</div>)}</div>
          </>}
        </section>
      </div>}
    </div>
  );
}

function RunStatusBadge({ status }: { status: string }) {
  const terminal = status === "completed" ? "bg-emerald-50 text-emerald-700" : status === "failed" ? "bg-rose-50 text-rose-700" : status === "cancelled" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700";
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${terminal}`}>{status}</span>;
}

export function ImageLightbox({ attachment, onClose, gallery, onSelect }: {
  attachment: ChatImagePreview; onClose: () => void; gallery?: ChatImagePreview[]; onSelect?: (image: ChatImagePreview) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const index = gallery?.findIndex(image => image.id === attachment.id) ?? -1;
  const previous = index > 0 ? gallery?.[index - 1] : undefined;
  const next = index >= 0 ? gallery?.[index + 1] : undefined;

  useEffect(() => {
    setZoom(1);
  }, [attachment.id]);

  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft" && previous) onSelect?.(previous);
      if (event.key === "ArrowRight" && next) onSelect?.(next);
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [onClose, onSelect, previous, next]);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm" role="presentation" onMouseDown={onClose}>
      <section className="w-[calc(100%-2rem)] max-w-5xl rounded-2xl border border-white/20 bg-slate-900 p-3 shadow-2xl" role="dialog" aria-modal="true" aria-label={`查看图片：${attachment.file_name}`} onMouseDown={(event) => event.stopPropagation()}>
        <div className="mb-3 flex items-center gap-2 text-white">
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{attachment.file_name}</p>
          <button type="button" onClick={() => setZoom((value) => Math.max(1, value - 0.25))} disabled={zoom <= 1} className="grid h-8 w-8 place-items-center rounded-lg bg-white/10 transition hover:bg-white/20 disabled:opacity-40" aria-label="缩小图片">
            <ZoomOut size={16} />
          </button>
          <span className="w-10 text-center text-xs tabular-nums text-slate-300">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => setZoom((value) => Math.min(3, value + 0.25))} disabled={zoom >= 3} className="grid h-8 w-8 place-items-center rounded-lg bg-white/10 transition hover:bg-white/20 disabled:opacity-40" aria-label="放大图片">
            <ZoomIn size={16} />
          </button>
          <button type="button" onClick={onClose} className="ml-1 grid h-8 w-8 place-items-center rounded-lg bg-white/10 transition hover:bg-white/20" aria-label="关闭图片预览">
            <X size={17} />
          </button>
        </div>
        {(previous || next) && <div className="mb-2 flex items-center justify-center gap-4 text-xs text-white">
          <button type="button" aria-label="上一张截图" disabled={!previous} className="rounded-lg bg-white/10 p-2 disabled:opacity-30" onClick={() => previous && onSelect?.(previous)}><ChevronLeft size={16}/></button>
          <span aria-live="polite">{index + 1} / {gallery?.length}</span>
          <button type="button" aria-label="下一张截图" disabled={!next} className="rounded-lg bg-white/10 p-2 disabled:opacity-30" onClick={() => next && onSelect?.(next)}><ChevronRight size={16}/></button>
        </div>}
        <div key={attachment.id} className="max-h-[calc(100dvh-11rem)] overflow-auto rounded-xl bg-black/30">
          <img src={attachment.previewUrl} alt={attachment.file_name} style={{ width: `${zoom * 100}%`, maxWidth: "none" }} className={gallery && zoom === 1 ? "block max-h-[calc(100dvh-11rem)] rounded-xl object-contain" : "block h-auto min-w-full rounded-xl"} />
        </div>
      </section>
    </div>
  );
}

function CitationItem({ citation, index, onOpenCodeFile }: { citation: KnowledgeCitation; index: number; onOpenCodeFile: (reference: ChatCodeFileReference) => void }) {
  const source = formatCitationSource(citation.metadata);
  const reference = resolveCodeFileReference(citation);
  return (
    <button type="button" disabled={!reference} onClick={() => reference && onOpenCodeFile(reference)} className={`block w-full rounded-lg border p-2 text-left transition ${reference ? "border-blue-200 bg-blue-50/40 hover:border-blue-400 hover:bg-blue-50" : "cursor-default border-zinc-200 bg-white"}`} title={reference ? "Open in the right file panel" : undefined}>
      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span>
          #{index} {source}
        </span>
        <span className="flex items-center gap-1">
          {reference && <FileCode2 size={12} className="text-blue-600" />}
          {typeof citation.score === "number" && <span>{citation.score.toFixed(3)}</span>}
        </span>
      </div>
      <p className="line-clamp-3 text-[12px] leading-5 text-zinc-700">{citation.text}</p>
    </button>
  );
}

function resolveCodeFileReference(citation: KnowledgeCitation): ChatCodeFileReference | null {
  const metadata = citation.metadata;
  if (!metadata) return null;
  const repositoryName = stringifyMeta(metadata.repository_name) || stringifyMeta(metadata.code_repository_name) || stringifyMeta(metadata.repository) || stringifyMeta(metadata.repo_name);
  const filePath = stringifyMeta(metadata.file_path) || stringifyMeta(metadata.relative_path) || stringifyMeta(metadata.source_path);
  if (!repositoryName || !filePath) return null;
  const rawLine = Number(metadata.line ?? metadata.line_number ?? metadata.start_line);
  return {
    repositoryName,
    filePath,
    line: Number.isFinite(rawLine) && rawLine > 0 ? rawLine : undefined,
  };
}

function resolveLlmModels(catalog: Catalog | null): CatalogModel[] {
  if (!catalog) return [];
  const profile = activeProfile(catalog, "llm");
  return profile?.models ?? [];
}

function formatCitationSource(metadata?: Record<string, unknown> | null) {
  if (!metadata) return "chunk";
  const fileName = stringifyMeta(metadata.file_name) || stringifyMeta(metadata.file_path) || "chunk";
  const page = stringifyMeta(metadata.page_label);
  return page ? `${fileName} p.${page}` : fileName;
}

function stringifyMeta(value: unknown) {
  if (value === null || value === undefined) return "";
  return String(value);
}

function extractRunStats(metadata: Record<string, unknown>): Partial<ChatMessage> {
  return {
    iteration: numberMeta(metadata.iteration),
    llmCalls: numberMeta(metadata.llm_calls),
    toolCalls: numberMeta(metadata.tool_calls),
    totalTokens: numberMeta(metadata.total_tokens),
    elapsedSeconds: numberMeta(metadata.elapsed_seconds),
  };
}

function numberMeta(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function formatCompactNumber(value: number) {
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 1 : 2)}k`;
  return String(value);
}

function appendTrace(trace: string[] | undefined, item: string | null) {
  if (!item) return trace;
  const next = [...(trace ?? [])];
  if (next[next.length - 1] !== item) {
    next.push(item);
  }
  return next.slice(-40);
}

function formatTraceEvent(event: ChatStreamEvent, translate: (key: TranslationKey, params?: Record<string, string | number>) => string) {
  const metadata = event.metadata ?? {};
  if (event.type === "loop") {
    const iteration = numberMeta(metadata.iteration);
    return iteration ? translate("chat.traceRound", { iteration }) : translate("chat.traceNewRound");
  }

  if (event.type === "label") {
    if (event.label === "TOOL") return translate("chat.traceToolReady");
    if (event.label === "FINISH") return translate("chat.traceFinal");
    if (event.label === "THINK") return translate("chat.traceThinking");
  }

  if (event.type === "tool") {
    return event.content || translate("chat.traceToolRunning");
  }

  if (event.type === "tool_request") {
    return translate("chat.traceToolRequest");
  }

  if (event.type === "tool_result") {
    if (event.content) return event.content;
    const citationCount = numberMeta(metadata.citation_count);
    return citationCount !== undefined ? translate("chat.traceToolResultWithCount", { count: citationCount }) : translate("chat.traceToolResult");
  }

  if (event.type === "thinking") {
    return event.content ? translate("chat.traceThinkingEvent") : translate("chat.traceThinkingModel");
  }

  return null;
}
