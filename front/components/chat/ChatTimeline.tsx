"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { QuestionRail, type Question } from "./ChatMessageNavigation";
import { nearChatBottom } from "./ChatSurface";

type Row = { id: string; historyId?: number; previousId?: number; role: string; status?: string };
type Position = { id: string; offset: number };
export type HistoryPage = { beforeMessageId: number } | { fromMessageId: number; exact?: boolean };

function readPosition(key: string): Position | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return value && Number(value.id) > 0 && Number.isFinite(value.offset) ? value : null;
  } catch { return null; }
}

function questionAt(questions: Question[], row?: Row) {
  if (!row) return -1;
  if (!row.historyId) {
    const index = questions.findIndex(q => q.id === row.id);
    return index < 0 ? questions.length - 1 : index;
  }
  let lo = 0, hi = questions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (Number(questions[mid].id) <= row.historyId) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function ChatTimeline<T extends Row>({ messages, sessionId, questions, onPage, bottomRequest, thinking, renderMessage }: {
  messages: T[];
  sessionId: string | null;
  questions: Question[];
  onPage: (page: HistoryPage, signal: AbortSignal) => Promise<void>;
  bottomRequest: number;
  thinking: ReactNode;
  renderMessage: (message: T) => ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const key = "aiagent:chat-position:" + sessionId;
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<HistoryPage | null>(null);
  const [target, setTarget] = useState<Position | null>(() => sessionId ? readPosition(key) : null);
  const moving = useRef(false);
  const position = useRef(target);
  const previousTop = useRef(0);
  const scrollFrame = useRef(0);
  const initial = useRef(true);
  const lastSend = useRef(bottomRequest);
  const list = useVirtualizer({
    count: messages.length,
    getScrollElement: () => container.current,
    getItemKey: useCallback((index: number) => messages[index].id, [messages]),
    estimateSize: index => messages[index].role === "user" ? 80 : 215,
    overscan: 4,
    paddingStart: 16, paddingEnd: 24, gap: 20, scrollPaddingStart: 16,
    anchorTo: "end", followOnAppend: true, scrollEndThreshold: 96,
    useFlushSync: false,
  });

  const load = useCallback((page: HistoryPage) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(null);
    void onPage(page, controller.signal).catch(() => {
      if (!controller.signal.aborted) setFailed(page);
    }).finally(() => {
      if (controller.signal.aborted) return;
      request.current = null;
      setBusy(false);
    });
  }, [onPage]);

  const jump = useCallback((id: string) => {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setFailed(null);
    setTarget({ id, offset: 16 });
  }, []);

  useLayoutEffect(() => {
    const save = () => {
      if (!sessionId) return;
      try {
        if (position.current) sessionStorage.setItem(key, JSON.stringify(position.current));
        else sessionStorage.removeItem(key);
      } catch { /* Storage may be disabled. */ }
    };
    window.addEventListener("pagehide", save);
    return () => {
      request.current?.abort();
      request.current = null;
      cancelAnimationFrame(scrollFrame.current);
      initial.current = true;
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [key, sessionId]);

  useLayoutEffect(() => {
    if (lastSend.current !== bottomRequest) {
      setFailed(null);
      lastSend.current = bottomRequest;
      setTarget(null);
      position.current = null;
      list.scrollToEnd();
      return;
    }
    if (target) {
      const index = messages.findIndex(m => m.id === target.id);
      if (index < 0) {
        if (!failed && Number(target.id) > 0) load({ fromMessageId: Number(target.id), exact: true });
        else if (!(Number(target.id) > 0)) setTarget(null);
        return;
      }
      initial.current = false;
      moving.current = true;
      list.scrollToIndex(index, { align: "start", onSettled: reached => {
        moving.current = false;
        if (!container.current || !reached) return;
        if (target.offset !== 16) list.scrollBy(16 - target.offset);
        position.current = target;
      } });
      setTarget(null);
    } else if (initial.current) {
      initial.current = false;
      list.scrollToEnd();
    }
  }, [bottomRequest, failed, list, load, messages, target]);

  // Direct navigation may leave unloaded messages between two loaded pages.
  // Use the actual predecessor ID, since IDs are shared across conversations.
  const hasGap = (index: number) => {
    const row = messages[index];
    return row.previousId != null && row.previousId !== messages[index - 1]?.historyId;
  };
  function handleScroll() {
    // React can receive a scroll event before the virtualizer updates its range.
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(readViewport);
  }

  function readViewport() {
    const el = container.current;
    if (!el) return;
    const top = el.scrollTop;
    const upwards = top < previousTop.current;
    previousTop.current = top;
    if (moving.current || target) return;
    const visible = list.getVirtualItems();
    const first = visible.find(item => item.end > top);
    if (nearChatBottom(el)) position.current = null;
    else if (first && messages[first.index]?.historyId)
      position.current = { id: String(messages[first.index].historyId), offset: first.start - top };
    if (busy || failed) return;
    if (upwards && top <= 120 && hasGap(0)) {
      load({ beforeMessageId: Number(messages[0].historyId) });
      return;
    }
    for (const item of visible) {
      if (!hasGap(item.index)) continue;
      const previous = messages[item.index - 1]?.historyId;
      if (upwards && item.start >= top - 16 && item.start <= top + 160) {
        load({ beforeMessageId: Number(messages[item.index].historyId) });
      } else if (!upwards && previous && item.start >= top && item.start <= top + el.clientHeight + 100) {
        load({ fromMessageId: previous + 1 });
      }
    }
  }

  const virtual = list.getVirtualItems();
  const current = virtual.slice().reverse().find(item => item.start <= (list.scrollOffset ?? 0) + 48) ?? virtual[0];
  return <div className="relative flex min-h-0 flex-1">
    <div ref={container} data-chat-history="" onScroll={handleScroll}
      className="workspace-scroll min-h-0 min-w-0 flex-1 overflow-y-auto pl-10 [overflow-anchor:none]">
      <div className="relative w-full" style={{ height: list.getTotalSize() }}>
        {virtual.map(item => {
          const message = messages[item.index];
          return <div key={item.key} data-index={item.index} ref={list.measureElement}
            data-chat-message={message.id} data-chat-question={message.role === "user" ? message.id : undefined}
            data-chat-stream={message.status === "streaming" || undefined}
            className="absolute left-0 w-full" style={{ top: item.start }}>
            {item.index > 0 && hasGap(item.index) && <button type="button" disabled={busy}
              className="mb-3 block w-full text-center text-xs text-blue-600"
              onClick={() => load({ beforeMessageId: Number(message.historyId) })}>加载中间的消息</button>}
            {renderMessage(message)}
            {item.index === messages.length - 1 && thinking}
          </div>;
        })}
      </div>
    </div>
    {(busy || failed) && <div role="status" className="absolute left-1/2 top-1 z-10 -translate-x-1/2 rounded-full bg-white px-3 py-1 text-xs shadow">
      {failed ? <>
        <button type="button" onClick={() => load(failed)}>历史消息加载失败，点击重试</button>
        {target && <button type="button" className="ml-3 text-blue-600" onClick={() => {
          setTarget(null);
          setFailed(null);
          position.current = null;
          list.scrollToEnd();
        }}>返回最新</button>}
      </> : "正在加载历史消息…"}
    </div>}
    <QuestionRail questions={questions} activeIndex={questionAt(questions, current && messages[current.index])} onJump={jump} />
  </div>;
}
