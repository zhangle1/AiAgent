"use client";

import { readRecoveryPointers, saveRecoveryPointer, removeRecoveryPointer } from "@/lib/chat-command-recovery";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cancelChatCommand, CHAT_STREAM_QUIET_AFTER_MS, getChatRuntimeId, heartbeatCodexRuntime, streamCompleteChat, type ChatCompleteRequest, type ChatDelivery, type ChatStreamEvent, type CodexSandboxMode } from "@/lib/chat-api";

export type ChatStreamStatus = "streaming" | "done" | "stopped" | "error";
export type ChatStreamHealth = "connecting" | "active" | "quiet";
export type ChatStreamTerminalReason = "completed" | "legacy_done" | "user_stopped" | "idle_timeout" | "transport_error" | "server_error" | "result_unknown";
export type ChatStreamRecord = {
  id: string;
  sessionId: string;
  deliveryState?: "queued" | "held" | "steered";
  goalMode?: boolean;
  stopping?: boolean;
  status: ChatStreamStatus;
  events: ChatStreamEvent[];
  startedAt: number;
  lastEventAt: number;
  observedAt: number;
  health: ChatStreamHealth;
  connectionHeartbeat?: boolean;
  lastEventType?: ChatStreamEvent["type"];
  terminalReason?: ChatStreamTerminalReason;
  errorMessage?: string;
  retryAt?: number;
  serverRejected?: boolean;
  unread: boolean;
  agent?: "codex" | "deepseek-harness" | "codebuddy";
};

type ChatStreamContextValue = {
  streams: Record<string, ChatStreamRecord>;
  startStream: (request: ChatCompleteRequest) => string;
  cancelStream: (streamId: string) => Promise<void>;
  observeDelivery: (row: ObservedChatDelivery) => void;
  retryStream: (streamId: string) => void;
  dismissFailedStream: (streamId: string) => boolean;
  markSessionViewed: (sessionId: string) => void;
  clearFinishedStreams: (sessionId: string) => void;
  activateCodexRuntime: (projectId: number, codexModelId?: string, codexReasoningEffort?: string, codexSandboxMode?: CodexSandboxMode) => void;
};

export type ObservedChatDelivery = Pick<ChatDelivery, "command_id" | "session_id" | "agent">;

const ChatStreamContext = createContext<ChatStreamContextValue | null>(null);

export function getChatRetryAction(stream: ChatStreamRecord) {
  if (stream.status !== "error" || stream.goalMode || stream.terminalReason === "result_unknown") return null;
  if (stream.terminalReason === "server_error") return stream.serverRejected ? "rerun" : null;
  return "recover";
}

function createStreamId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function ChatStreamProvider({ children }: { children: ReactNode }) {
  const [streams, setStreams] = useState<Record<string, ChatStreamRecord>>({});
  const streamsRef = useRef(streams);
  const pendingUpdatesRef = useRef(new Map<string, Array<(stream: ChatStreamRecord) => ChatStreamRecord>>());
  const flushTimerRef = useRef<number | null>(null);
  const controllersRef = useRef(new Map<string, AbortController>());
  const requestsRef = useRef(new Map<string, ChatCompleteRequest>());
  const codexProjectIdRef = useRef<number | null>(null);
  const codexModelIdRef = useRef<string | undefined>(undefined);
  const codexReasoningEffortRef = useRef<string | undefined>(undefined);
  const codexSandboxModeRef = useRef<CodexSandboxMode>("full-access");

  // WebSocket frames often arrive faster than the browser can comfortably render
  // Markdown. Commit a short batch together so typing remains stable.
  const flushUpdates = useCallback(() => {
    if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current);
    flushTimerRef.current = null;
    if (pendingUpdatesRef.current.size === 0) return;
    const pending = pendingUpdatesRef.current;
    pendingUpdatesRef.current = new Map();
    let next = streamsRef.current;
    for (const [streamId, transforms] of pending) {
      const current = next[streamId];
      if (!current) continue;
      next = { ...next, [streamId]: transforms.reduce((stream, transform) => transform(stream), current) };
    }
    streamsRef.current = next;
    setStreams(next);
  }, []);

  const update = useCallback((streamId: string, transform: (stream: ChatStreamRecord) => ChatStreamRecord) => {
    if (!streamsRef.current[streamId]) return;
    const pending = pendingUpdatesRef.current.get(streamId) ?? [];
    pending.push(transform);
    pendingUpdatesRef.current.set(streamId, pending);
    if (flushTimerRef.current === null) flushTimerRef.current = window.setTimeout(flushUpdates, 24);
  }, [flushUpdates]);

  const startStream = useCallback((request: ChatCompleteRequest, retryId?: string) => {
    flushUpdates();
    const sessionId = request.session_id?.trim();
    if (!sessionId) throw new Error("Chat session is required.");
    const active = Object.values(streamsRef.current).filter(stream => stream.sessionId === sessionId && controllersRef.current.has(stream.id));
    if (active.length && (request.goal || active.some(stream => stream.goalMode) || !request.delivery_intent && !request.recover_only))
      throw new Error("当前会话已有活动请求；目标模式请先暂停，普通消息可选择排队继续。");
    if (active.length >= 100) throw new Error("本会话最多保留 100 条待执行消息。");
    const activeSessions = new Set(Object.values(streamsRef.current).filter(stream => stream.status === "streaming").map(stream => stream.sessionId));
    if (activeSessions.size >= 10 && !activeSessions.has(sessionId)) throw new Error("A user can run at most 10 chat sessions at the same time.");

    const streamId = retryId ?? request.command_id ?? createStreamId();
    if (controllersRef.current.has(streamId)) return streamId;
    request = request.goal ? request : { ...request, command_id: request.command_id ?? streamId };
    const previousCommandId = requestsRef.current.get(streamId)?.command_id;
    if (previousCommandId && previousCommandId !== request.command_id) removeRecoveryPointer(previousCommandId);
    requestsRef.current.set(streamId, request);
    if (!request.goal) saveRecoveryPointer(streamId, request);
    const controller = new AbortController();
    controllersRef.current.set(streamId, controller);
    const streamRequest = { ...request, client_runtime_id: getChatRuntimeId() };
    const initialEvents: ChatStreamEvent[] = streamRequest.debug_trace && streamRequest.trace_id
      ? [{ type: "debug_trace", debug_trace: { trace_id: streamRequest.trace_id, stage: "browser_submit", status: "completed", elapsed_ms: 0, duration_ms: 0, provider: streamRequest.agent === "codex" ? "codex" : "openai_compatible", transport: "browser" } }]
      : [];
    const startedAt = Date.now();
    const record: ChatStreamRecord = { id: streamId, sessionId, status: "streaming", deliveryState: active.length && request.delivery_intent ? "queued" : undefined, goalMode: !!request.goal, events: initialEvents, startedAt, lastEventAt: startedAt, observedAt: startedAt, health: "connecting", unread: false, agent: request.agent };
    const next = { ...Object.fromEntries(Object.entries(streamsRef.current).map(([id, stream]) => [id,
      stream.sessionId === sessionId ? { ...stream, retryAt: undefined } : stream,
    ])), [streamId]: record };
    streamsRef.current = next;
    setStreams(next);

    const browserTrace = initialEvents[0]?.debug_trace;
    const traceStart = browserTrace ? performance.now() : 0;
    let firstContent = true;
    let firstThinking = true;
    let pendingEvents: ChatStreamEvent[] = [];
    let receivedAt = startedAt;
    let receivedHeartbeat = false;
    const mark = (stage: string) => {
      if (browserTrace) pendingEvents.push({ type: "debug_trace", debug_trace: {
        ...browserTrace, stage: `browser_${stage}`, elapsed_ms: Math.round(performance.now() - traceStart), duration_ms: null,
      } });
    };
    void streamCompleteChat(streamRequest, (event) => {
      if (event.type === "heartbeat") {
        if (!receivedHeartbeat) {
          receivedHeartbeat = true;
          update(streamId, current => ({ ...current, connectionHeartbeat: true }));
        }
        return;
      }
      if (event.type === "error" && request.command_id) removeRecoveryPointer(request.command_id);
      if (event.type === "session_ready") {
        window.dispatchEvent(new Event("aiagent:chat-session-messages-updated"));
        if (request.recover_only) window.dispatchEvent(new CustomEvent("aiagent:chat-history-ready", { detail: { sessionId } }));
      }
      receivedAt = Date.now();
      const needsUpdate = pendingEvents.length === 0;
      const firstText = firstContent && !!event.content && (event.type === "content" || event.type === "done");
      if (browserTrace) {
        if (firstText) mark("first_content");
        if (event.type === "delivery_accepted" || event.type === "done" || event.type === "completed") mark(event.type);
      }
      pendingEvents.push(event);
      if (needsUpdate) {
        update(streamId, current => {
          const batch = pendingEvents;
          pendingEvents = [];
          let deliveryState = current.deliveryState;
          let failure: ChatStreamEvent | undefined;
          for (const item of batch) {
            switch (item.type) {
              case "delivery_queued": deliveryState = "queued"; break;
              case "delivery_held": deliveryState = "held"; break;
              case "delivery_steered": deliveryState = "steered"; break;
              case "delivery_started": deliveryState = undefined; break;
              case "error": failure = item; break;
            }
          }
          const outcomeUnknown = failure?.metadata?.outcome_unknown === true;
          return {
            ...current, deliveryState, health: "active", lastEventAt: receivedAt, observedAt: receivedAt,
            lastEventType: batch[batch.length - 1].type,
            events: current.events.concat(batch),
            ...(failure ? {
              status: "error" as const, serverRejected: !outcomeUnknown && !request.recover_only,
              terminalReason: outcomeUnknown ? "result_unknown" as const : "server_error" as const,
              errorMessage: failure.content || "Chat stream failed.",
            } : {}),
          };
        });
      }
      const immediate = firstText || (event.type === "thinking" && firstThinking)
        || event.type === "delivery_accepted" || event.type === "delivery_started" || event.type === "delivery_queued" || event.type === "done"
        || event.type === "completed" || event.type === "cancelled" || event.type === "error";
      if (firstText) firstContent = false;
      if (event.type === "thinking") firstThinking = false;
      if (immediate) flushUpdates();
    }, controller.signal).then(() => {
      if (controller.signal.aborted) return;
      flushUpdates();
      update(streamId, (current) => ({
        ...current,
        status: current.lastEventType === "cancelled" ? "stopped" : current.status === "error" ? "error" : "done",
        stopping: false,
        observedAt: Date.now(),
        terminalReason: current.lastEventType === "cancelled" ? "user_stopped" : current.status === "error" ? current.terminalReason : current.events.some((event) => event.type === "completed") ? "completed" : "legacy_done",
        unread: true,
        retryAt: undefined,
      }));
      flushUpdates();
      const completed = streamsRef.current[streamId];
      if (completed?.status === "stopped") {
        removeRecoveryPointer(request.command_id ?? streamId);
        window.dispatchEvent(new Event("aiagent:chat-session-messages-updated"));
        window.dispatchEvent(new Event("aiagent:chat-queue-updated"));
        return;
      }
      if (completed?.deliveryState === "held" || completed?.deliveryState === "steered") {
        if (completed.deliveryState === "steered") removeRecoveryPointer(request.command_id ?? streamId);
        window.dispatchEvent(new Event("aiagent:chat-session-messages-updated"));
        window.dispatchEvent(new Event("aiagent:chat-queue-updated"));
        return;
      }
      if (completed?.status === "done") removeRecoveryPointer(request.command_id ?? streamId);
      if (completed?.status === "error") {
        window.dispatchEvent(new CustomEvent("aiagent:chat-stream-failed", { detail: { sessionId, streamId, projectId: request.code_project_id, stopped: false, error: completed.errorMessage } }));
        window.dispatchEvent(new Event("aiagent:chat-session-messages-updated"));
        return;
      }
      const contentEvents = completed?.events ?? [];
      // "done" 携带服务端聚合后的完整回答；流式 content 仅用于界面实时展示，不能作为原型文件的主来源。
      const content = [...contentEvents].reverse().find((event) => (event.type === "done" || event.type === "completed") && event.content?.trim())?.content
        ?? contentEvents.filter((event) => event.type === "content").map((event) => event.content ?? "").join("");
      const promptSuggestionRequested = Boolean(request.prompt_suggestions && !request.recover_only && completed?.terminalReason === "completed");
      const finalMetadata = promptSuggestionRequested
        ? [...contentEvents].reverse().find(event => event.type === "completed")?.metadata
        : undefined;
      const assistantMessageId = finalMetadata?.assistant_message_id;
      const promptSuggestionMessageId = finalMetadata?.prompt_suggestion_available === true &&
        typeof assistantMessageId === "number" && Number.isSafeInteger(assistantMessageId) && assistantMessageId > 0
        ? assistantMessageId : undefined;
      window.dispatchEvent(new CustomEvent("aiagent:chat-stream-complete", { detail: { sessionId, streamId, commandId: request.command_id, projectId: request.code_project_id, content, promptSuggestionRequested, promptSuggestionMessageId } }));
      window.dispatchEvent(new Event("aiagent:chat-session-messages-updated"));
    }).catch((error) => {
      flushUpdates();
      const stream = streamsRef.current[streamId];
      if (!stream) return;
      const reportedFailure = stream.terminalReason === "server_error" || stream.terminalReason === "result_unknown";
      const stopped = !reportedFailure && (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError"));
      const message = stream.errorMessage ?? (error instanceof Error ? error.message : "Chat stream failed.");
      const idleTimeout = !stopped && error instanceof Error && "code" in error && error.code === "chat_stream_idle_timeout";
      const failedAt = Date.now();
      update(streamId, (current) => ({
        ...current,
        status: stopped ? "stopped" : "error",
        observedAt: Date.now(),
        terminalReason: reportedFailure ? stream.terminalReason : stopped ? "user_stopped" : idleTimeout ? "idle_timeout" : "transport_error",
        errorMessage: current.errorMessage ?? (stopped ? undefined : message),
        unread: !stopped,
        retryAt: stopped || request.goal || reportedFailure ? undefined : failedAt + 20_000,
        events: stopped || current.events.some((event) => event.type === "error") ? current.events : [...current.events, { type: "error", content: message }],
      }));
      window.dispatchEvent(new CustomEvent("aiagent:chat-stream-failed", { detail: { sessionId, streamId, projectId: request.code_project_id, stopped, error: message } }));
      window.dispatchEvent(new Event("aiagent:chat-session-messages-updated"));
    }).finally(() => controllersRef.current.delete(streamId));
    return streamId;
  }, [flushUpdates, update]);

  useEffect(() => {
    // Defer until after the development StrictMode setup/cleanup cycle.
    const timer = window.setTimeout(() => {
      for (const pointer of readRecoveryPointers()) {
        try { startStream({ ...pointer, message: "", recover_only: true }, pointer.command_id); } catch { /* active session wins */ }
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [startStream]);

  const cancelRetry = useCallback((streamId: string) => {
    update(streamId, (current) => ({ ...current, retryAt: undefined }));
    flushUpdates();
  }, [flushUpdates, update]);

  const dismissFailedStream = useCallback((streamId: string) => {
    flushUpdates();
    const current = streamsRef.current;
    if (current[streamId]?.status !== "error") return false;
    const commandId = requestsRef.current.get(streamId)?.command_id;
    if (commandId) removeRecoveryPointer(commandId);
    requestsRef.current.delete(streamId);
    const next = { ...current };
    delete next[streamId];
    streamsRef.current = next;
    setStreams(next);
    controllersRef.current.get(streamId)?.abort();
    return true;
  }, [flushUpdates]);

  const retryStream = useCallback((streamId: string) => {
    const stream = streamsRef.current[streamId];
    const request = requestsRef.current.get(streamId);
    if (!stream || !request || controllersRef.current.has(streamId)) return;
    const action = getChatRetryAction(stream);
    if (!action) return;
    cancelRetry(streamId);
    try {
      // A terminal command replays its error forever. Only explicit user action
      // can start a new operation; transport recovery retains the original ID.
      if (action === "rerun") {
        if (!window.confirm("重新执行本轮消息？之前已完成的工具操作可能再次执行，请先核对执行结果。")) return;
        startStream({ ...request, command_id: createStreamId(), recover_only: false }, streamId);
      } else if (request.delivery_intent && stream.events.some(event =>
        event.type === "delivery_accepted" || event.type === "session_ready" || event.type === "delivery_started" || event.type === "delivery_queued")) {
        startStream({ ...request, message: "", recover_only: true, resume_queued: false }, streamId);
      } else {
        startStream(request, streamId);
      }
    } catch {
      // Another turn or the global concurrency limit can prevent a retry.
      // Keep the failed turn available for an explicit retry, without a busy loop.
    }
  }, [cancelRetry, startStream]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      Object.values(streamsRef.current).forEach((stream) => {
        if (stream.status === "error" && stream.retryAt !== undefined && stream.retryAt <= Date.now()) retryStream(stream.id);
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [retryStream]);

  const observeDelivery = useCallback((row: ObservedChatDelivery) => {
    const entry = [...requestsRef.current].find(([, request]) =>
      request.command_id === row.command_id && request.session_id === row.session_id);
    const id = entry?.[0] ?? row.command_id;
    if (controllersRef.current.has(id)) return;
    const previous = streamsRef.current[id];
    if (previous?.terminalReason === "completed" || previous?.status === "stopped" ||
      previous?.terminalReason === "server_error" || previous?.terminalReason === "result_unknown") return;
    startStream({ session_id: row.session_id, command_id: row.command_id, agent: row.agent,
      message: "", recover_only: true, delivery_intent: "queue" }, id);
  }, [startStream]);

  const cancelStream = useCallback(async (streamId: string) => {
    const request = requestsRef.current.get(streamId);
    if (!request?.delivery_intent) {
      if (request?.command_id && request.session_id && !request.goal)
        void cancelChatCommand(request.command_id, request.session_id).catch(() => {});
      controllersRef.current.get(streamId)?.abort();
      return;
    }
    if (request.command_id && request.session_id) {
      if (streamsRef.current[streamId]?.stopping) return;
      update(streamId, current => ({ ...current, stopping: true }));
      flushUpdates();
      try {
        const result = await cancelChatCommand(request.command_id, request.session_id);
        if (!result.accepted) throw new Error("停止请求未受理，请核对任务状态后重试。");
        // Keep listening for the authoritative terminal event, including a completion racing Stop.
        return;
      } catch (error) {
        update(streamId, current => ({ ...current, stopping: false }));
        flushUpdates();
        throw error;
      }
    }
    controllersRef.current.get(streamId)?.abort();
  }, [flushUpdates, update]);
  const markSessionViewed = useCallback((sessionId: string) => {
    const current = streamsRef.current;
    const changed = Object.values(current).some((stream) => stream.sessionId === sessionId && stream.unread);
    if (!changed) return;
    const next = Object.fromEntries(Object.entries(current).map(([id, stream]) => [id, stream.sessionId === sessionId ? { ...stream, unread: false } : stream]));
    streamsRef.current = next;
    setStreams(next);
  }, []);

  const clearFinishedStreams = useCallback((sessionId: string) => {
    const current = streamsRef.current;
    const entries = Object.entries(current);
    // Completed answers are replaced by persisted history. Keep stopped/failed attempts in this
    // browser session so users can still inspect why a turn did not finish after switching away.
    const remaining = entries.filter(([, stream]) => stream.sessionId !== sessionId || stream.status !== "done");
    if (remaining.length === entries.length) return;
    const next = Object.fromEntries(remaining);
    entries.forEach(([id]) => { if (!next[id]) requestsRef.current.delete(id); });
    streamsRef.current = next;
    setStreams(next);
  }, []);

  const activateCodexRuntime = useCallback((projectId: number, codexModelId?: string, codexReasoningEffort?: string, codexSandboxMode: CodexSandboxMode = "full-access") => {
    if (!Number.isFinite(projectId) || projectId <= 0) return;
    codexProjectIdRef.current = projectId;
    codexModelIdRef.current = codexModelId;
    codexReasoningEffortRef.current = codexReasoningEffort;
    codexSandboxModeRef.current = codexSandboxMode;
    void heartbeatCodexRuntime(projectId, codexModelId, codexReasoningEffort, codexSandboxMode).catch(() => {
      // Sending remains available; the stream request will surface a real Codex failure if one occurs.
    });
  }, []);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const now = Date.now();
      Object.values(streamsRef.current).forEach((stream) => {
        if (stream.status !== "streaming") return;
        update(stream.id, (current) => ({
          ...current,
          observedAt: now,
          health: now - current.lastEventAt >= CHAT_STREAM_QUIET_AFTER_MS
            ? "quiet"
            : current.lastEventType ? "active" : "connecting",
        }));
      });
    }, 5_000);
    return () => window.clearInterval(intervalId);
  }, [update]);

  useEffect(() => {
    const heartbeat = () => {
      const projectId = codexProjectIdRef.current;
      if (projectId) void heartbeatCodexRuntime(projectId, codexModelIdRef.current, codexReasoningEffortRef.current, codexSandboxModeRef.current).catch(() => {});
    };
    const intervalId = window.setInterval(heartbeat, 25_000);
    document.addEventListener("visibilitychange", heartbeat);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", heartbeat);
    };
  }, []);

  useEffect(() => () => {
    controllersRef.current.forEach((controller) => controller.abort());
    if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current);
  }, []);
  const value = useMemo(() => ({ streams, startStream, observeDelivery, cancelStream, retryStream, dismissFailedStream, markSessionViewed, clearFinishedStreams, activateCodexRuntime }), [streams, startStream, observeDelivery, cancelStream, retryStream, dismissFailedStream, markSessionViewed, clearFinishedStreams, activateCodexRuntime]);
  return <ChatStreamContext.Provider value={value}>{children}</ChatStreamContext.Provider>;
}

export function useChatStreams() {
  const value = useContext(ChatStreamContext);
  if (!value) throw new Error("ChatStreamProvider is required.");
  return value;
}
