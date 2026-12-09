"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getChatPromptSuggestion } from "@/lib/chat-api";

const settingKey = "aiagent:chat-prompt-suggestions";
type Candidate = { scope: string; messageId: number };
type Completion = { sessionId: string; projectId?: number; promptSuggestionMessageId?: number };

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
  const [enabled, setEnabled] = useState(false);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [result, setResult] = useState<{ source: Candidate; text: string } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const latestMessageId = useRef(0);

  const dismiss = useCallback(() => {
    controllerRef.current?.abort();
    setCandidate(null);
    setResult(null);
  }, []);

  useEffect(() => {
    try { setEnabled(localStorage.getItem(settingKey) === "1"); } catch { /* storage is optional */ }
  }, []);

  useEffect(() => { dismiss(); }, [dismiss, scope]);
  useEffect(() => { if (busy) dismiss(); }, [busy, dismiss]);

  const toggle = () => {
    const next = !enabled;
    if (!next) dismiss();
    setEnabled(next);
    try { localStorage.setItem(settingKey, next ? "1" : "0"); } catch { /* keep the in-memory setting */ }
  };

  useEffect(() => {
    const hide = () => { if (document.hidden) dismiss(); };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [dismiss]);

  useEffect(() => {
    if (!enabled || !supported || blocked) { dismiss(); return; }
    if (!sessionId) return;
    const complete = (event: Event) => {
      const { detail } = event as CustomEvent<Completion>;
      const messageId = detail?.promptSuggestionMessageId;
      if (document.hidden || detail?.sessionId !== sessionId || (detail.projectId ?? null) !== projectId ||
          !messageId || messageId <= latestMessageId.current) return;
      latestMessageId.current = messageId;
      dismiss();
      setCandidate({ scope, messageId });
    };
    window.addEventListener("aiagent:chat-stream-complete", complete);
    return () => window.removeEventListener("aiagent:chat-stream-complete", complete);
  }, [blocked, dismiss, enabled, projectId, scope, sessionId, supported]);

  useEffect(() => {
    if (!sessionId || !enabled || !supported || blocked || busy || !candidate || candidate.scope !== scope) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const timer = window.setTimeout(async () => {
      try {
        const text = await getChatPromptSuggestion(sessionId, candidate.messageId, controller.signal);
        if (text && !controller.signal.aborted) setResult({ source: candidate, text });
      } catch { /* predictions are optional */ }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [blocked, busy, candidate, enabled, scope, sessionId, supported]);

  const suggestion = enabled && supported && !blocked && !busy && result?.source === candidate && candidate?.scope === scope
    ? result.text : null;
  return { enabled, toggle, dismiss, suggestion };
}
