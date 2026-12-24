"use client";

import Link from "next/link";
import { ImportDialog } from "./ImportDialog";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, ChevronDown, FileUp, Info, Library, ListFilter, Menu, Plus, Search, UserRound, X } from "lucide-react";
import { listBooks } from "@/lib/reading-api";
import type { ReadingBook } from "@/lib/reading-types";
import { listSessions } from "@/lib/session-api";
import { sessionBook } from "@/lib/reading";

const primary = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-blue-700 disabled:opacity-50";

const covers = [
  "from-blue-400 to-blue-700", "from-teal-400 to-teal-700", "from-violet-400 to-violet-700",
  "from-orange-400 to-orange-700", "from-slate-500 to-slate-800", "from-rose-400 to-rose-700",
];

function BookCover({ book }: { book: ReadingBook }) {
  const color = covers[parseInt(book.id.slice(0, 6), 16) % covers.length];
  const initial = book.title.match(/[A-Za-z0-9]{1,2}|[\p{L}\p{N}]/u)?.[0].toUpperCase();
  return <div aria-hidden className={`relative grid h-[76px] w-14 shrink-0 place-items-center rounded-[4px_8px_8px_4px] bg-gradient-to-br pl-1 text-xl font-bold text-white shadow-md ${color}`}>
    <span className="absolute inset-y-0 left-1 w-px bg-black/10 shadow-[1px_0_0_#ffffff45]"/>
    {initial || <BookOpen size={21}/>}
  </div>;
}

function BookProgress({ book }: { book: ReadingBook }) {
  const page = book.progress?.page ?? 0;
  const percent = page / book.pages * 100;
  const label = percent > 0 && percent < 1 ? "<1" : percent < 100 ? Math.min(99, Math.round(percent)) : 100;
  return <div>
    <div className="mb-2 flex items-center justify-between text-xs tabular-nums text-slate-500">
      {page ? `已读到第 ${page} / ${book.pages} 页` : "尚未阅读"}
      <span className={page ? "font-semibold text-blue-700" : ""}>{label}%</span>
    </div>
    <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
      <div className="h-full rounded-full bg-blue-500" style={{ width: percent + "%" }}/>
    </div>
  </div>;
}

type BookProps = { book: ReadingBook; session?: string };

function ReadLink({ book, session }: BookProps) {
  return <Link href={session ? "/reading?session=" + session : "/reading?book=" + book.id}
    aria-description={book.title}
    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-50 px-3 py-2 text-[13px] font-medium text-blue-700 transition after:absolute after:inset-0 after:rounded-2xl hover:bg-blue-600 hover:text-white focus-visible:after:ring-2 focus-visible:after:ring-blue-500">
    {book.progress ? "继续阅读" : "开始阅读"}<ArrowRight size={15}/>
  </Link>;
}

function BookCard({ book, session, onDetails }: BookProps & { onDetails: () => void }) {
  return <article aria-label={book.title} className="relative flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition min-[1360px]:p-5 hover:border-blue-300 hover:shadow-md">
    <div className="flex items-start gap-2.5 min-[1360px]:gap-3.5">
      <BookCover book={book}/>
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-3 text-balance font-semibold leading-[1.45] text-slate-900 [overflow-wrap:anywhere]" title={book.title}>{book.title}</h3>
        <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">
          <span className="truncate rounded-md bg-slate-100 px-2 py-1 text-slate-600">{book.category}</span>
          <span className="shrink-0">{book.pages} 页</span>
        </div>
      </div>
      <button type="button" onClick={onDetails} aria-label={"查看书籍详情 " + book.title} title="查看书籍详情"
        className="relative z-10 -ml-1 -mr-1.5 -mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-400 transition hover:bg-blue-50 hover:text-blue-700">
        <Info size={17}/>
      </button>
    </div>
    {book.description && <p className="mt-3 line-clamp-2 text-[13px] leading-[1.65] text-slate-600 [overflow-wrap:anywhere]">{book.description}</p>}
    <div className="mt-auto pt-4"><BookProgress book={book}/></div>
    <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
        <UserRound size={14} className="shrink-0"/><span className="truncate">{book.importer} 导入</span>
      </span>
      <ReadLink book={book} session={session}/>
    </div>
  </article>;
}

function BookDetails({ book, session, close }: BookProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby="book-detail-title" onCancel={close}
    className="m-auto w-[min(92vw,500px)] rounded-2xl bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/35 backdrop:backdrop-blur-[3px]">
    <div className="flex max-h-[85dvh] flex-col p-5 sm:p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 id="book-detail-title" className="font-semibold">书籍详情</h2>
        <button className="icon-button" onClick={close} aria-label="关闭书籍详情"><X size={18}/></button>
      </div>
      <div className="workspace-scroll overflow-y-auto text-sm leading-6 text-slate-600 [overflow-wrap:anywhere]">
        <div className="flex items-start gap-4">
          <BookCover book={book}/>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900">{book.title}</h3>
            <p className="mt-1">{book.category} · {book.pages} 页</p>
            <p className="text-xs leading-5 text-slate-500">{book.importer} 导入 · {new Date(book.created_at).toLocaleDateString("zh-CN")}</p>
          </div>
        </div>
        <p className="mt-4 whitespace-pre-wrap">{book.description || "暂无简介"}</p>
      </div>
      <div className="mt-5 flex shrink-0 items-center gap-4 border-t border-slate-100 pt-4">
        <div className="min-w-0 flex-1"><BookProgress book={book}/></div>
        <div className="relative"><ReadLink book={book} session={session}/></div>
      </div>
    </div>
  </dialog>;
}

export function Bookshelf() {
  const [books, setBooks] = useState<ReadingBook[]>();
  const [sessions, setSessions] = useState<Record<string,string>>({});
  const [company, setCompany] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const filterRow = useRef<HTMLDivElement>(null);
  const [showAll, setShowAll] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    listBooks(controller.signal).then(rows => { if (!controller.signal.aborted) setBooks(rows); })
      .catch(ex => { if (!controller.signal.aborted) setError(ex.message); });
    listSessions(controller.signal, true).then(rows => {
      if (controller.signal.aborted) return;
      const recent: Record<string,string> = {};
      for (const row of rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at))) {
        const id = sessionBook(row.id);
        if (id) recent[id] ??= row.id;
      }
      setSessions(recent);
    }).catch(() => { /* Reading positions are independent of the conversation list. */ });
    return () => controller.abort();
  }, [company, refresh]);
  const recent = (books ?? []).filter(item => item.progress).sort((a, b) => b.progress!.updated_at.localeCompare(a.progress!.updated_at));
  const source = company ? books ?? [] : recent;
  const categories = Array.from(new Set(books?.map(item => item.category)));
  const filters = Array.from(new Set(source.map(item => item.category)));
  const search = query.trim().toLocaleLowerCase();
  const visible = source.filter(item => (!category || item.category === category) &&
    (!search || [item.title, item.description, item.category, item.importer].some(text => text.toLocaleLowerCase().includes(search))));
  const filtered = !!(search || category);
  const details = books?.find(book => book.id === selectedId);

  function resetFilters() {
    setQuery("");
    setCategory("");
    setShowAll(false);
    filterRow.current?.scrollTo({ left: 0 });
  }

  function switchShelf(next: boolean) {
    if (company === next) return;
    resetFilters();
    setCompany(next);
  }

  return <main className="flex h-full min-w-0 flex-col bg-slate-50 text-slate-900">
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:px-7">
      <button className="lg:hidden" aria-label="打开工作台抽屉" onClick={() => window.dispatchEvent(new Event("aiagent:mobile-drawer-toggle"))}><Menu size={19}/></button>
      <BookOpen size={20} className="hidden text-blue-600 sm:block"/><h1 className="font-semibold">阅读</h1>
      <button className={primary + " ml-auto"} onClick={() => setAdding(true)}><Plus size={16}/>导入书籍</button>
    </header>
    <div className="workspace-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1264px] px-4 py-5 pb-24 sm:px-12 sm:pt-9 lg:pt-10">
        <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-5">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight sm:text-[28px]">我的书架</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">书籍全公司共享，阅读进度仅自己可见。</p>
          </div>
          {books && <dl className="grid w-full grid-cols-3 divide-x divide-slate-200 sm:w-auto">
            {[["公司藏书", books.length], ["最近阅读", recent.length], ["书籍类型", categories.length]].map(([label, count]) =>
              <div key={label} className="flex items-center justify-center gap-1.5 sm:flex-col-reverse sm:gap-1 sm:px-6">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="text-base font-semibold tabular-nums sm:text-2xl">{count}</dd>
              </div>)}
          </dl>}
        </div>
        <div className="mt-5 flex flex-col gap-3 sm:mt-8 sm:flex-row sm:gap-4">
          <div role="group" aria-label="书架范围" className="grid shrink-0 grid-cols-2 rounded-xl bg-slate-200/70 p-1">
            {[{ label: "继续阅读", icon: BookOpen, all: false }, { label: "公司书库", icon: Library, all: true }].map(({label, icon: Icon, all}) =>
              <button key={label} aria-pressed={company === all} onClick={() => switchShelf(all)}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${company === all ? "bg-white text-blue-700 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>
                <Icon size={16}/>{label}
              </button>)}
          </div>
          <label className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-3.5 text-slate-400" size={17}/>
            <input type="search" aria-label="搜索书籍" placeholder="搜索书名、类型、简介或导入人"
              className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3 text-sm placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
              value={query} onChange={e => setQuery(e.target.value)}/>
          </label>
        </div>
        {!!filters.length && <div ref={filterRow} role="group" aria-label="筛选类型" className="mt-3 flex items-center gap-2 overflow-x-auto py-1 [scrollbar-color:#cbd5e1_transparent] [scrollbar-width:thin] sm:flex-wrap sm:overflow-visible">
          <span className="mr-1 inline-flex shrink-0 items-center gap-1 text-xs text-slate-500"><ListFilter size={15}/>类型</span>
          {["", ...filters].map((name, index) => !showAll && index > 7 && name !== category ? null :
            <button key={name} aria-pressed={category === name} title={name || "全部"} onClick={() => setCategory(name)}
              className={`max-w-full shrink-0 truncate rounded-full px-3.5 py-1.5 text-[13px] transition ${category === name ? "bg-blue-600 font-medium text-white" : "bg-slate-200/60 text-slate-600 hover:bg-blue-100 hover:text-blue-700"}`}>
              {name || "全部"}
            </button>)}
          {filters.length > 7 && <button aria-expanded={showAll} onClick={() => setShowAll(!showAll)} className="inline-flex shrink-0 items-center gap-1 px-2 py-1 text-[13px] text-blue-700">
            {showAll ? "收起" : "更多类型"}<ChevronDown className={showAll ? "rotate-180" : ""} size={14}/>
          </button>}
        </div>}
        {error ? <p role="alert" className="mt-6 text-sm text-rose-700">{error} <button className="underline" onClick={() => setRefresh(n => n + 1)}>重试</button></p>
          : !books ? <p role="status" className="mt-6 text-sm text-slate-500">正在读取书架…</p>
          : !visible.length ? <div className="mt-6 flex flex-col items-center rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-16 text-center">
            <BookOpen size={38} strokeWidth={1.4} className="mb-5 text-blue-600"/>
            <h3 className="font-semibold">{filtered ? "没有匹配的书籍" : books.length ? "还没有阅读记录" : "从一本 PDF 开始"}</h3>
            <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">{filtered ? "换个关键词或类型再试。" : books.length ? "从公司书库打开一本书，下次就能在这里接着读。" : "导入 PDF 后，按页截图或框选图表，让 AI 帮你梳理要点。"}</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              {filtered && <button className={primary} onClick={resetFilters}>清除筛选</button>}
              {!company && !!books.length && <button className="flex items-center gap-2 rounded-lg border px-4 py-2 text-sm hover:bg-slate-50" onClick={() => switchShelf(true)}><Library size={16}/>浏览公司书库</button>}
              {!filtered && !books.length && <button className={primary} onClick={() => setAdding(true)}><FileUp size={16}/>导入 PDF</button>}
            </div>
          </div> : <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,281px),1fr))] gap-4 min-[1360px]:gap-5">
            {visible.map(book => <BookCard key={book.id} book={book} session={sessions[book.id]} onDetails={() => setSelectedId(book.id)}/>)}
          </div>}
      </div>
    </div>
    {details && <BookDetails book={details} session={sessions[details.id]} close={() => setSelectedId(null)}/>}
    {adding && <ImportDialog categories={categories} close={() => setAdding(false)}/>}
  </main>;
}
