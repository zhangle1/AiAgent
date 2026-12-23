"use client";

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { performanceHandoffParam } from "@/lib/performance-monitor-report";
import type { ChatFileAttachment } from "@/lib/chat-api";

export type PerformanceChatDraft = { message: string; attachment?: ChatFileAttachment };

const PerformanceChatDraftContext = createContext<{
  stage: (id: string, draft: PerformanceChatDraft) => void;
  read: (id: string) => PerformanceChatDraft | undefined;
} | null>(null);

export function PerformanceChatDraftProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const handoffId = useSearchParams().get(performanceHandoffParam);
  const pending = useRef<{ id: string; draft: PerformanceChatDraft; opened: boolean } | undefined>(undefined);
  useEffect(() => {
    if (pending.current?.opened && (pathname !== "/chat" || handoffId !== pending.current.id))
      pending.current = undefined;
  }, [pathname, handoffId]);
  const handoff = useMemo(() => ({
    stage(id: string, draft: PerformanceChatDraft) {
      pending.current = { id, draft, opened: false };
    },
    read(id: string) {
      if (pending.current?.id !== id) return undefined;
      // The route may remount while AuthGate rechecks the existing login.
      pending.current.opened = true;
      return pending.current.draft;
    },
  }), []);
  return <PerformanceChatDraftContext.Provider value={handoff}>{children}</PerformanceChatDraftContext.Provider>;
}

export function usePerformanceChatDraft() {
  return useContext(PerformanceChatDraftContext);
}
