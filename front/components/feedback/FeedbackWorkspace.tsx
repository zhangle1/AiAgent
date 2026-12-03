"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowDownToLine, ChevronRight, ClipboardList, Plus, RefreshCw, X } from "lucide-react";
import { createFeedback, feedbackAttachmentUrl, getFeedback, listFeedback, updateFeedback } from "@/lib/feedback-api";
import type { FeedbackCategory, FeedbackDetail, FeedbackPage, FeedbackStatus } from "@/lib/feedback-types";

const categories: Record<FeedbackCategory, string> = { bug: "问题反馈", feature: "功能建议", other: "其他" };
const statuses: Record<FeedbackStatus, { label: string; color: string }> = {
  pending: { label: "待处理", color: "bg-amber-100 text-amber-900" },
  resolved: { label: "已处理", color: "bg-emerald-100 text-emerald-900" },
  closed: { label: "已结束", color: "bg-slate-100 text-slate-700" },
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });
const panelClass = "min-w-0 rounded-2xl border border-slate-200 bg-white";
const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus-visible:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-200";
const buttonClass = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45";
const primaryClass = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-45";
const pageSize = 30;

export function FeedbackWorkspace() {
  const [status, setStatus] = useState<FeedbackStatus | "">("");
  const [mine, setMine] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<FeedbackPage | null>(null);
  const [listError, setListError] = useState("");
  const [selection, setSelection] = useState<"create" | { id: string } | null>(null);
  const [notice, setNotice] = useState("");
  const reload = () => setRevision((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setPage(null);
    setListError("");
    void listFeedback(status, mine, offset, signal).then((result) => {
      if (!signal.aborted) setPage(result);
    }).catch((error: Error) => {
      if (!signal.aborted) setListError(error.message);
    });
    return () => controller.abort();
  }, [status, mine, offset, revision]);

  function created(ticket: FeedbackDetail) {
    setSelection({ id: ticket.summary.id });
    setStatus("");
    setOffset(0);
    setNotice("工单已提交。");
    reload();
  }

  return <main className="min-h-screen bg-slate-50 px-4 pb-12 pt-20 sm:px-7 lg:pt-9">
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">反馈工单</h1>
          <p className="mt-1 text-sm text-slate-600">提交问题或功能建议，查看平台工单的处理进度。</p>
        </div>
        <button type="button" className={primaryClass} disabled={selection === "create"} onClick={() => { setNotice(""); setSelection("create"); }}><Plus size={16} />新建工单</button>
      </header>
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{notice}</p>}
      <div className={`grid items-start gap-5 ${selection ? "xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.85fr)]" : ""}`}>
        {selection && <section className={`${panelClass} xl:col-start-2 xl:row-start-1`}>
          {selection === "create" ? <NewTicket onCreated={created} onClose={() => setSelection(null)} />
            : <TicketDetails key={selection.id} id={selection.id} onClose={() => setSelection(null)} onUpdated={reload} />}
        </section>}
        <section aria-label="工单列表" className={`${panelClass} xl:col-start-1 xl:row-start-1`}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
            <div role="group" aria-label="工单范围" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
              {[false, true].map((value) => <button key={String(value)} type="button" aria-pressed={mine === value}
                onClick={() => { setMine(value); setOffset(0); }}
                className={`rounded-md px-3 py-1.5 text-sm ${mine === value ? "bg-white font-medium text-blue-700 shadow-sm" : "text-slate-600"}`}>
                {value ? "我的工单" : "全部工单"}
              </button>)}
            </div>
            <div className="flex items-center gap-2">
              <select aria-label="工单状态筛选" value={status} onChange={(event) => { setStatus(event.target.value as FeedbackStatus | ""); setOffset(0); }} className={inputClass}>
                <option value="">所有状态</option>
                {Object.entries(statuses).map(([value, info]) => <option key={value} value={value}>{info.label}</option>)}
              </select>
              <button type="button" aria-label="刷新工单" className={buttonClass} onClick={reload}><RefreshCw size={16} /></button>
            </div>
          </div>
          {listError ? <p role="alert" className="p-4 text-sm text-rose-700">{listError}</p>
            : !page ? <p role="status" className="p-8 text-center text-sm text-slate-500">正在读取工单…</p>
            : page.items.length === 0 ? <div className="p-10 text-center text-sm text-slate-500"><ClipboardList size={26} className="mx-auto mb-3" />没有符合条件的工单</div>
            : <ul className="divide-y divide-slate-100">{page.items.map((ticket) => {
              const active = selection && selection !== "create" && selection.id === ticket.id;
              const content = <>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-slate-900">{ticket.title}</p>
                  <p className="mt-1 text-xs text-slate-500">{categories[ticket.category]} · {dateFormat.format(new Date(ticket.created_at))}{ticket.is_mine ? " · 我的工单" : ""}</p>
                </div>
                <StatusBadge status={ticket.status} />
                {ticket.can_view_details && <ChevronRight size={15} className="shrink-0 text-slate-400" />}
              </>;
              return <li key={ticket.id}>
                {ticket.can_view_details ? <button type="button" aria-expanded={Boolean(active)}
                  onClick={() => { setNotice(""); setSelection({ id: ticket.id }); }}
                  className={`flex w-full items-center gap-2 px-4 py-4 text-left hover:bg-blue-50/60 ${active ? "bg-blue-50" : ""}`}>{content}</button>
                  : <div className="flex items-center gap-2 px-4 py-4">{content}</div>}
              </li>;
            })}</ul>}
          {page && (offset > 0 || page.has_more) && <div className="flex items-center justify-end gap-3 border-t border-slate-200 p-4">
            <button type="button" disabled={offset === 0} className={buttonClass} onClick={() => setOffset((value) => value - pageSize)}>上一页</button>
            <span className="text-xs text-slate-500">第 {offset / pageSize + 1} 页</span>
            <button type="button" disabled={!page.has_more} className={buttonClass} onClick={() => setOffset((value) => value + pageSize)}>下一页</button>
          </div>}
        </section>
      </div>
    </div>
  </main>;
}

function StatusBadge({ status }: { status: FeedbackStatus }) {
  return <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${statuses[status].color}`}>{statuses[status].label}</span>;
}

function PanelHeader({ title, onClose, disabled }: { title: string; onClose: () => void; disabled?: boolean }) {
  return <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
    <h2 className="text-base font-semibold text-slate-900">{title}</h2>
    <button type="button" disabled={disabled} aria-label="关闭工单面板" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-45" onClick={onClose}><X size={17} /></button>
  </header>;
}

function NewTicket({ onCreated, onClose }: { onCreated: (ticket: FeedbackDetail) => void; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try { onCreated(await createFeedback({ title, category, description, files })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "提交失败，请重试。"); }
    finally { setBusy(false); }
  }

  return <>
    <PanelHeader title="新建工单" onClose={onClose} disabled={busy} />
    <form onSubmit={submit} className="space-y-4 p-4">
      <label className="block space-y-1 text-sm font-medium">公开标题
        <input className={inputClass} disabled={busy} required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="简要说明问题或建议" />
      </label>
      <p className="text-xs leading-5 text-slate-600">登录用户可以看到标题、分类和状态。请勿在标题写入隐私信息。</p>
      <label className="block space-y-1 text-sm font-medium">分类
        <select className={inputClass} aria-label="分类" disabled={busy} value={category} onChange={(event) => setCategory(event.target.value as FeedbackCategory)}>
          {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="block space-y-1 text-sm font-medium">问题描述
        <textarea className={inputClass} disabled={busy} rows={6} required maxLength={8000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="可填写复现步骤、实际表现和预期结果" />
      </label>
      <p className="text-xs leading-5 text-slate-600">描述和附件仅提交者与超级管理员可见。</p>
      <label className="block space-y-1 text-sm font-medium">上传附件
        <input type="file" multiple disabled={busy} accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.md,.markdown,.csv,.log,.json"
          className="block w-full text-sm text-slate-600 file:mr-2 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:text-blue-700" onChange={(event) => {
            const next = [...files, ...Array.from(event.target.files ?? [])];
            event.target.value = "";
            if (next.length > 5 || next.some((file) => file.size === 0 || file.size > 5 * 1024 * 1024)) {
              setError("最多上传 5 个附件，单个文件须大于 0 且不超过 5 MiB。");
              return;
            }
            setFiles(next);
            setError("");
          }} />
      </label>
      <p className="text-xs leading-5 text-slate-600">支持常见图片、PDF、TXT、Markdown、CSV、日志和 JSON。文本使用 UTF-8，每个文件最多 5 MiB。</p>
      {!!files.length && <ul className="space-y-1 text-sm">{files.map((file, index) => <li key={index} className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1">
        <span className="min-w-0 truncate">{file.name}</span>
        <button type="button" disabled={busy} aria-label={`移除 ${file.name}`} onClick={() => setFiles((current) => current.filter((_, item) => item !== index))} className="p-1 text-slate-600"><X size={15} /></button>
      </li>)}</ul>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <button type="submit" className={primaryClass} disabled={busy || !title.trim() || !description.trim()}>{busy ? "正在提交…" : "提交工单"}</button>
    </form>
  </>;
}

function TicketDetails({ id, onClose, onUpdated }: { id: string; onClose: () => void; onUpdated: () => void }) {
  const [ticket, setTicket] = useState<FeedbackDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError("");
    void getFeedback(id, controller.signal).then((detail) => {
      if (!controller.signal.aborted) setTicket(detail);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setLoadError(error.message);
    });
    return () => controller.abort();
  }, [id, revision]);

  return <>
    <PanelHeader title="工单详情" onClose={onClose} />
    {loadError ? <div className="space-y-2 p-4"><p role="alert" className="text-sm text-rose-700">{loadError}</p><button type="button" className={buttonClass} onClick={() => setRevision((value) => value + 1)}>重试</button></div>
      : !ticket ? <p role="status" className="p-4 text-sm text-slate-500">正在读取详情…</p>
      : <div className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-2"><h3 className="min-w-0 break-words text-lg font-semibold text-slate-900">{ticket.summary.title}</h3><StatusBadge status={ticket.summary.status} /></div>
        <p className="break-words text-xs text-slate-500">{ticket.submitted_by} · {categories[ticket.summary.category]} · {dateFormat.format(new Date(ticket.summary.created_at))}</p>
        <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-800">{ticket.description}</p>
        {!!ticket.attachments.length && <div>
          <h4 className="mb-2 text-sm font-medium text-slate-800">附件</h4>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">{ticket.attachments.map((file) => {
            const url = feedbackAttachmentUrl(id, file.id);
            return <li key={file.id} className="min-w-0 rounded-lg border border-slate-200 p-2">
              {file.content_type.startsWith("image/") && <a href={feedbackAttachmentUrl(id, file.id, true)} target="_blank" rel="noreferrer" aria-label={`查看 ${file.name}`}><img alt={file.name} src={feedbackAttachmentUrl(id, file.id, true)} className="mb-2 h-28 w-full rounded-md bg-slate-50 object-contain" loading="lazy" /></a>}
              <a href={url} download className="flex items-center gap-2 text-sm text-blue-700 hover:underline"><ArrowDownToLine size={15} className="shrink-0" /><span className="min-w-0 break-all">{file.name}</span></a>
            </li>;
          })}</ul>
        </div>}
        {ticket.can_manage ? <ManageTicket key={ticket.version} ticket={ticket} onSaved={(updated) => { setTicket(updated); onUpdated(); }}
          onReload={() => { setTicket(null); setRevision((value) => value + 1); }} />
          : ticket.resolution && <section className="rounded-lg border border-slate-200 p-3"><h4 className="text-sm font-medium">处理说明</h4><p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{ticket.resolution}</p></section>}
      </div>}
  </>;
}

function ManageTicket({ ticket, onSaved, onReload }: { ticket: FeedbackDetail; onSaved: (updated: FeedbackDetail) => void; onReload: () => void }) {
  const [status, setStatus] = useState(ticket.summary.status);
  const [resolution, setResolution] = useState(ticket.resolution);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try { onSaved(await updateFeedback(ticket.summary.id, { status, resolution, version: ticket.version })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "保存失败，请重试。"); }
    finally { setBusy(false); }
  }

  return <form onSubmit={save} className="space-y-3 rounded-lg border border-slate-200 p-3">
    <h4 className="text-sm font-semibold">处理工单</h4>
    <label className="block space-y-1 text-sm">状态<select className={inputClass} aria-label="处理状态" disabled={busy} value={status} onChange={(event) => setStatus(event.target.value as FeedbackStatus)}>
      {Object.entries(statuses).map(([value, info]) => <option key={value} value={value}>{info.label}</option>)}
    </select></label>
    <label className="block space-y-1 text-sm">处理说明（提交者可见）<textarea className={inputClass} disabled={busy} rows={3} maxLength={4000} value={resolution} onChange={(event) => setResolution(event.target.value)} /></label>
    {error && <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">{error}<button type="button" onClick={onReload} className="underline">重新读取工单</button></p>}
    <button type="submit" className={primaryClass} disabled={busy || (status === ticket.summary.status && resolution === ticket.resolution)}>{busy ? "正在保存…" : "保存处理结果"}</button>
  </form>;
}
