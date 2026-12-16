"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, BadgeCheck, BookOpen, Check, ChevronRight, ClipboardCheck, CodeXml, FileText, Headphones, LayoutGrid, Link2, Rocket, Search, UserRound, Wrench, X, type LucideIcon } from "lucide-react";
import type { BotTemplate } from "@/lib/bot-types";
import { BotAvatar } from "./BotAvatar";

const categories: Record<string, LucideIcon> = {
  全部: LayoutGrid, 编程: CodeXml, 业务与验收: ClipboardCheck, "发布与 CI": Rocket,
  支持与分诊: Headphones, 规划与文档: FileText, 运维: Wrench, 个人助理: UserRound,
};
type Props = {
  items: BotTemplate[]; initial?: string; choose: (item: BotTemplate) => void;
};
export function BotTemplates({ items, initial, choose }: Props) {
  const [filter, setFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(initial);
  const [showDetail, setShowDetail] = useState(!!initial);
  const [copy, setCopy] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const words = query.toLowerCase().trim().split(/\s+/);
  const templates = items.filter(t => t.id !== "blank-v1" && (filter === "全部" || t.category === filter)
    && words.every(word => [t.name, t.category, t.summary, t.role, t.firstStep, t.example].join(" ").toLowerCase().includes(word)));
  const groups = Array.from(new Set(templates.map(t => t.category)));
  const selected = templates.find(t => t.id === picked) || templates[0];
  useEffect(() => {
    if (details.current) details.current.scrollTop = 0;
    setCopy("");
  }, [selected?.id]);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query, filter]);

  async function copyLink() {
    const link = location.origin + "/chat?botTemplate=" + encodeURIComponent(selected.id);
    try { await navigator.clipboard.writeText(link); setCopy("ok"); }
    catch { setCopy(link); }
  }
  return <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1.7fr)_minmax(330px,1fr)]">
    <div className={"min-h-0 min-w-0 flex-col border-slate-200 md:flex md:border-r " + (showDetail ? "hidden" : "flex")}>
      <div className="space-y-3 px-4 pb-2 pt-4 md:px-6">
        <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-slate-500 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-200">
          <Search size={16}/>
          <input autoFocus={!initial} value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索模板" aria-label="搜索模板"
            onKeyDown={e => {
              if (!selected || e.nativeEvent.isComposing) return;
              if (e.key === "Enter") { e.preventDefault(); choose(selected); }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const index = Math.max(0, Math.min(templates.length - 1, templates.indexOf(selected) + (e.key === "ArrowDown" ? 1 : -1)));
                setPicked(templates[index].id);
                list.current?.querySelectorAll("button")[index]?.scrollIntoView({ block: "nearest" });
              }
            }} className="h-9 min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none"/>
          {query && <button aria-label="清空搜索" onClick={() => setQuery("")}><X size={15}/></button>}
        </div>
        <div className="flex flex-wrap gap-1">
          {Object.entries(categories).map(([name, Icon]) => <button key={name} aria-pressed={filter === name} onClick={() => { setFilter(name); setPicked(undefined); }}
            className={"flex items-center gap-1 rounded-lg border px-1.5 py-1 text-xs " + (filter === name ? "border-blue-100 bg-blue-100 text-blue-800" : "border-slate-200 text-slate-600 hover:bg-slate-100")}>
            <Icon size={13}/>{name}
          </button>)}
        </div>
      </div>
      <div ref={list} className="workspace-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4 md:px-4">
        {groups.map(category => {
          const Icon = categories[category] || LayoutGrid;
          return <section key={category}>
            <h3 className="sticky top-0 z-[1] flex items-center gap-1.5 bg-white px-2 py-2.5 text-xs font-medium text-slate-500"><Icon size={14}/>{category}</h3>
            {templates.filter(t => t.category === category).map(t =>
              <button key={t.id} aria-label={t.name} aria-pressed={t.id === selected.id}
                onClick={() => { setPicked(t.id); setShowDetail(true); }}
                className={"flex w-full scroll-mt-10 items-center gap-3 rounded-xl px-2 py-2 text-left " + (t.id === selected.id ? "bg-slate-100" : "hover:bg-slate-50")}>
                <BotAvatar template={t.id}/>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-medium text-slate-800">{t.name}{t.requires && <span className="rounded-md border border-slate-200 px-1.5 text-[10px] font-normal text-slate-500">需要资料</span>}</span>
                  <span className="mt-0.5 block truncate text-xs leading-5 text-slate-500">{t.summary}</span>
                </span><ChevronRight size={16} className="text-slate-400 md:hidden"/>
              </button>)}
          </section>;
        })}
        {!selected && <div className="py-16 text-center text-sm text-slate-500">没有找到匹配的模板
          <button className="mx-auto mt-3 block text-blue-700" onClick={() => { setQuery(""); setFilter("全部"); }}>查看全部模板</button></div>}
      </div>
    </div>
    <div className={"min-h-0 min-w-0 flex-col bg-slate-50/70 md:flex " + (showDetail ? "flex" : "hidden")}>
      {selected && <>
        <div className="shrink-0 space-y-4 px-5 pb-3 pt-5 md:px-6">
          <button onClick={() => setShowDetail(false)} className="flex items-center gap-1 text-xs text-slate-600 md:hidden"><ArrowLeft size={15}/>返回模板列表</button>
          <div className="flex items-center gap-3">
            <div className="grid h-14 w-14 place-items-center"><div className="scale-[1.45]"><BotAvatar template={selected.id}/></div></div>
            <div className="min-w-0 flex-1"><h3 className="text-lg font-semibold">{selected.name}</h3>
              <p className="flex items-center gap-1 text-xs text-slate-500">{selected.category} · 坤伴内置 <BadgeCheck size={14} className="text-blue-600"/></p>
            </div>
            <button title="复制模板链接" aria-label="复制模板链接" onClick={copyLink} className="rounded-lg p-2 text-slate-500 hover:bg-slate-200">{copy === "ok" ? <Check size={16}/> : <Link2 size={16}/>}</button>
          </div>
          {copy && (copy === "ok" ? <p role="status" className="text-xs text-emerald-700">模板链接已复制</p> : <input aria-label="模板链接" readOnly className="w-full rounded border p-2 text-xs" value={copy} onFocus={e => e.target.select()}/>)}
          <p className="text-sm leading-6 text-slate-600">{selected.summary}。</p>
          <button className="w-full rounded-lg bg-slate-800 py-2.5 text-sm font-medium text-white hover:bg-slate-700" onClick={() => choose(selected)}>使用模板…</button>
        </div>
        <div ref={details} className="workspace-scroll min-h-0 flex-1 space-y-5 overflow-auto px-5 pb-6 pt-2 text-sm leading-6 text-slate-600 md:px-6">
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="mb-1 flex items-center gap-2 text-xs text-slate-500"><div className="-mx-2 -my-1.5 scale-50"><BotAvatar template={selected.id}/></div><strong>{selected.name}</strong>回复示例</div>
            <p>{selected.example}</p>
          </div>
          <div><h4 className="mb-1 text-xs font-semibold text-slate-700">它首先会做什么</h4><p>{selected.firstStep}</p></div>
          <div><h4 className="mb-2 text-xs font-semibold text-slate-700">包含内容</h4>
            <p className="flex items-center gap-2 font-medium"><BookOpen size={15}/>职责与工作清单 · SOUL.md</p>
            <ul className="ml-6 mt-1 list-inside list-disc text-xs leading-6">{selected.checklist.map(item => <li key={item}>{item}</li>)}</ul>
          </div>
          {selected.requires && <p className="rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-800">需要资料 · {selected.requires}</p>}
        </div>
      </>}
    </div>
  </div>;
}
