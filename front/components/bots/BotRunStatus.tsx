"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Clock3, Cpu, LoaderCircle, Wrench } from "lucide-react";
import type { BotRun } from "@/lib/bot-types";
import { modelLabel } from "./BotModelPicker";

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + " 秒";
  return Math.floor(seconds / 60) + " 分 " + String(seconds % 60).padStart(2, "0") + " 秒";
}

function RunClock({ elapsedMs, active }: { elapsedMs: number; active: boolean }) {
  const [time, setTime] = useState(elapsedMs);
  useEffect(() => {
    if (!active) return;
    // Resync to each server snapshot. A quiet tool call still ticks without network polling.
    const start = performance.now() - elapsedMs;
    const tick = () => setTime(previous => Math.max(previous, performance.now() - start));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active, elapsedMs]);
  return <span className={"inline-flex items-center gap-1 whitespace-nowrap tabular-nums " + (active ? "text-blue-700" : "text-slate-500")}>
    <Clock3 size={13}/>{active ? "已运行 " + duration(time) : "耗时 " + (elapsedMs < 1000 ? "不足 1 秒" : duration(elapsedMs))}
  </span>;
}

export function BotRunStatus({ run, trace, active }: { run: BotRun; trace: string[]; active: boolean }) {
  const list = useRef<HTMLOListElement>(null);
  const follow = useRef(true);
  const [expanded, setExpanded] = useState(true);
  const open = active && expanded;
  const latest = trace.at(-1);
  useEffect(() => {
    if (open && list.current && follow.current) list.current.scrollTop = list.current.scrollHeight;
  }, [open, latest]);
  return <>
    {run.model && <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-slate-600" title="执行模型">
      <Cpu size={13} className="shrink-0"/><span className="break-all">{run.codex ? modelLabel("codex:" + run.model, run.effort) : run.model}</span>
    </span>}
    <RunClock elapsedMs={run.elapsedMs} active={active}/>
    {active && trace.length > 0 && <div className="min-w-0 basis-full rounded-xl border border-blue-100 bg-blue-50/50">
      <button type="button" aria-expanded={open} onClick={() => { follow.current = true; setExpanded(!open); }}
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs hover:bg-slate-100/70">
        <LoaderCircle size={14} className="shrink-0 animate-spin text-blue-600 motion-reduce:animate-none"/>
        <span className="min-w-0 flex-1 font-medium text-blue-800">{latest?.slice(11)}</span>
        {run.toolCalls > 0 && <span className="inline-flex shrink-0 items-center gap-1 text-slate-500"><Wrench size={12}/>{run.toolCalls} 次调用</span>}
        <ChevronDown size={14} className={open ? "rotate-180" : ""}/>
      </button>
      {open && <ol ref={list} aria-label="执行步骤" onScroll={event => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
      }} className="workspace-scroll mx-3 mb-2 max-h-36 overflow-y-auto overscroll-contain border-t border-slate-200/70 pt-1">
        {trace.map((line, index) => {
          const current = index === trace.length - 1;
          return <li key={index} className={"flex items-center gap-2 py-1 text-xs " + (current ? "text-blue-700" : "text-slate-600")}>
            {current ? <span className="mx-0.5 size-2 shrink-0 rounded-full bg-blue-500 motion-safe:animate-pulse"/> : <Check size={12} className="shrink-0 text-slate-400"/>}
            <span className="shrink-0 font-mono text-[11px] text-slate-500">{line.slice(0, 8)}</span>
            <span>{line.slice(11)}</span>
          </li>;
        })}
      </ol>}
    </div>}
  </>;
}
