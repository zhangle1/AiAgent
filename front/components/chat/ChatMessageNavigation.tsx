"use client";

import { type RefObject, memo, useEffect, useLayoutEffect, useRef, useState } from "react";

export type Question = { id: string; content: string };
const step = 36;

// Bot conversations use ordinary DOM rows rather than the paged project timeline.
export function ChatMessageNavigation({ messages, scrollRef }: {
  messages: (Question & { role: string })[];
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const questions = messages.filter(message => message.role === "user");
  const [activeId, setActiveId] = useState("");
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const update = () => {
      const top = container.getBoundingClientRect().top + 48;
      const elements = container.querySelectorAll<HTMLElement>("[data-chat-question]");
      let current = elements[0];
      for (const element of elements) {
        if (element.getBoundingClientRect().top > top) break;
        current = element;
      }
      setActiveId(current?.dataset.chatQuestion ?? "");
    };
    const observer = new ResizeObserver(update);
    observer.observe(container);
    if (container.firstElementChild) observer.observe(container.firstElementChild);
    container.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      container.removeEventListener("scroll", update);
    };
  }, [messages, scrollRef]);
  return <QuestionRail questions={questions} activeIndex={questions.findIndex(q => q.id === activeId)} onJump={id => {
    const container = scrollRef.current;
    const target = Array.from(container?.querySelectorAll<HTMLElement>("[data-chat-question]") ?? []).find(el => el.dataset.chatQuestion === id);
    if (!container || !target) return;
    container.scrollTo({ top: container.scrollTop + target.getBoundingClientRect().top - container.getBoundingClientRect().top - 16,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }} />;
}

export const QuestionRail = memo(function QuestionRail({ questions, activeIndex, onJump }: {
  questions: Question[];
  activeIndex: number;
  onJump: (id: string) => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const start = Math.max(0, Math.min(first - 5, questions.length - 32));
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail || activeIndex < 0) return;
    const top = activeIndex * step;
    rail.scrollTop = Math.max(top + step - rail.clientHeight, Math.min(top, rail.scrollTop));
    setFirst(Math.floor(rail.scrollTop / step));
  }, [activeIndex, questions.length]);

  if (!questions.length) return null;

  return <nav aria-label="会话导航" className="pointer-events-none absolute inset-y-3 -left-1 z-20 flex w-8 flex-col justify-center sm:-left-3">
    <div ref={railRef} className="pointer-events-auto flex max-h-[min(100%,18rem)] flex-col overflow-y-auto overscroll-contain [overflow-anchor:none] [scrollbar-width:none]"
      onScroll={event => setFirst(Math.floor(event.currentTarget.scrollTop / step))}>
      {start > 0 && <div aria-hidden style={{ flex: "0 0 " + start * step + "px" }} />}
      {questions.slice(start, start + 32).map((question, localIndex) => {
        const index = start + localIndex;
        const active = index === activeIndex;
        const preview = question.content.trim().replace(/\s+/g, " ") || "附件消息";
        return <div key={question.id} className="group shrink-0" onMouseEnter={() => setDismissed(false)}>
          <button type="button" aria-label={`跳转到第 ${index + 1} 条提问：${preview.slice(0, 80)}`} aria-current={active ? "step" : undefined}
            onKeyDown={event => { if (event.key === "Escape") setDismissed(true); }}
            onFocus={() => setDismissed(false)}
            onClick={() => {
              onJump(question.id);
              setDismissed(true);
            }}
            className="flex h-9 w-8 items-center justify-start rounded-md px-1 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-blue-500">
            <span aria-hidden="true" className={`h-[3px] rounded-full motion-safe:transition-all group-hover:w-6 group-hover:bg-blue-500 group-focus-within:bg-blue-500 ${active ? "w-6 bg-slate-700" : "w-3 bg-slate-300"}`} />
          </button>
          {!dismissed && <div className="pointer-events-none absolute left-10 top-1/2 hidden w-64 max-w-[65vw] -translate-y-1/2 rounded-xl border border-slate-200 bg-white/95 p-3 text-xs leading-5 text-slate-600 shadow-lg backdrop-blur group-hover:block group-focus-within:block">
            <p className="mb-1 font-semibold text-slate-800">第 {index + 1} 条提问</p>
            <p className="line-clamp-4 break-words">{preview.slice(0, 300)}</p>
          </div>}
        </div>;
      })}
      {questions.length > start + 32 && <div aria-hidden style={{ flex: "0 0 " + (questions.length - start - 32) * step + "px" }} />}
    </div>
  </nav>;
});
