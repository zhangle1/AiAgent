"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getChatPromptSuggestion, type ChatPromptSuggestion } from "@/lib/chat-api";

const settingKey = "aiagent:chat-prompt-suggestions";
type Candidate = { scope: string; messageId?: number };
type Completion = { sessionId: string; projectId?: number; promptSuggestionRequested?: boolean; promptSuggestionMessageId?: number };

export function useChatPromptSuggestion({
  sessionId, projectId, scope, supported, blocked, busy,
}: {
  sessionId: string | null;
  projectId: number | null;
  scope: string;
  supported: boolean;
  blocked: boolean;
  busy: boolean;
}) {
  const [enabled, setEnabled] = useState(true);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [result, setResult] = useState<{ candidate: Candidate; response: ChatPromptSuggestion } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const latestMessageId = useRef(0);

  const dismiss = useCallback(() => {
    controllerRef.current?.abort();
    setCandidate(null);
    setResult(null);
  }, []);

  useEffect(() => {
    try { setEnabled(localStorage.getItem(settingKey) !== "0"); } catch { /* storage is optional */ }
  }, []);

  useEffect(() => { latestMessageId.current = 0; dismiss(); }, [dismiss, scope]);
  useEffect(() => { if (busy) dismiss(); }, [busy, dismiss]);

  const toggle = () => {
    const next = !enabled;
    if (!next) dismiss();
    setEnabled(next);
    try { localStorage.setItem(settingKey, next ? "1" : "0"); } catch { /* keep the in-memory setting */ }
  };

  useEffect(() => {
    if (!enabled || !supported || blocked) { dismiss(); return; }
    if (!sessionId) return;
    const complete = (event: Event) => {
      const { detail } = event as CustomEvent<Completion>;
      const messageId = detail?.promptSuggestionMessageId;
      if (detail?.sessionId !== sessionId || (detail.projectId ?? null) !== projectId ||
          !detail.promptSuggestionRequested || (messageId && messageId <= latestMessageId.current)) return;
      if (messageId) latestMessageId.current = messageId;
      dismiss();
      setCandidate({ scope, messageId });
    };
    window.addEventListener("aiagent:chat-stream-complete", complete);
    return () => window.removeEventListener("aiagent:chat-stream-complete", complete);
  }, [blocked, dismiss, enabled, projectId, scope, sessionId, supported]);

  useEffect(() => {
    if (!sessionId || !enabled || !supported || blocked || busy || !candidate || candidate.scope !== scope) return;
    const { messageId } = candidate;
    if (!messageId) {
      setResult({ candidate, response: { suggestion: null, source: "unavailable" } });
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    // Sampling is single-use. Wait for a visible tab before starting, but keep an in-flight request alive.
    const sample = async () => {
      if (document.hidden) {
        document.addEventListener("visibilitychange", sample, { once: true, signal: controller.signal });
        return;
      }
      const timeout = window.setTimeout(() => {
        if (controller.signal.aborted) return;
        controller.abort();
        setResult({ candidate, response: { suggestion: null, source: "unavailable" } });
      }, 35_000);
      try {
        const response = await getChatPromptSuggestion(sessionId, messageId, controller.signal);
        if (!response || (response.suggestion != null && typeof response.suggestion !== "string")) {
          throw new Error("Invalid prediction response");
        }
        if (!controller.signal.aborted) setResult({ candidate, response });
      } catch {
        if (!controller.signal.aborted) setResult({ candidate, response: { suggestion: null, source: "unavailable" } });
      } finally { window.clearTimeout(timeout); }
    };
    const timer = window.setTimeout(sample, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [blocked, busy, candidate, enabled, scope, sessionId, supported]);

  useEffect(() => {
    if (!result || result.response.suggestion) return;
    const timer = window.setTimeout(dismiss, 5000);
    return () => window.clearTimeout(timer);
  }, [dismiss, result]);

  const active = enabled && supported && !blocked && !busy && candidate?.scope === scope;
  const response = active && result?.candidate === candidate ? result?.response : undefined;
  const suggestion = response?.suggestion ?? null;
  const status = !active || suggestion ? null : !response ? "正在预测下一句…"
    : response.source === "unavailable" ? "本轮提示词预测暂不可用" : "本轮暂无合适的建议";
  return { enabled, toggle, dismiss, suggestion, status, projectStarter: response?.source === "project_starter" };
}
