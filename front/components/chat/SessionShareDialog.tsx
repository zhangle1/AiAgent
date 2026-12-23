"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Link2, X } from "lucide-react";
import { getSessionShare, publishSessionShare, revokeSessionShare, type SessionShareState, type SessionSummary } from "@/lib/session-api";

export function SessionShareDialog({ session, onClose }: { session: SessionSummary; onClose: () => void }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<SessionShareState | null>(null);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [requestVersion, setRequestVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getSessionShare(session.id, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setState(value);
      setSelection(new Set(value.answers.map(answer => answer.id)));
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [requestVersion, session.id]);

  const link = state?.link;
  const url = link?.token ? new URL(`/chat-share/${link.token}`, window.location.origin).href : "";

  function reload() {
    setError("");
    setState(null);
    setCopied(false);
    setRequestVersion(version => version + 1);
  }

  async function publish() {
    if (busy || !state?.preview_revision || !selection.size) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const published = await publishSessionShare(session.id, [...selection], state.preview_revision);
      setState({ link: published, answers: [], preview_revision: null });
    } catch (error) {
      setError(error instanceof Error ? error.message : "创建分享链接失败。");
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await revokeSessionShare(session.id);
      setNotice("已撤销分享，旧链接已失效。");
      reload();
    } catch (error) {
      setError(error instanceof Error ? error.message : "撤销分享失败。");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    setNotice("");
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      linkInput.current?.focus();
      linkInput.current?.select();
      if (document.execCommand("copy")) setCopied(true);
      else setNotice("链接已选中，可手动复制。");
    }
  }

  function toggleAnswer(id: number) {
    setSelection(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto max-h-[min(88dvh,720px)] w-[calc(100%_-_2rem)] max-w-xl rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/40">
      <div className="flex max-h-[min(88dvh,720px)] flex-col">
        <header className="flex shrink-0 items-start gap-3 border-b border-slate-100 px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-700"><Link2 size={19} /></span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-base font-semibold">分享会话回答</h2>
            <p className="mt-0.5 truncate text-xs text-slate-500">{session.title}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="关闭分享" className="grid size-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-40"><X size={17} /></button>
        </header>
        <div className="workspace-scroll min-h-0 overflow-x-hidden overflow-y-auto px-5 py-4">
          {notice && <p role="status" className="mb-3 text-sm text-slate-600">{notice}</p>}
          {error && <div role="alert" className="mb-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">
            {error} <button type="button" onClick={reload} className="ml-1 underline underline-offset-2">刷新</button>
          </div>}
          {!state && !error && <p role="status" className="text-sm text-slate-500">正在读取分享状态…</p>}
          {link && <>
            <p className="text-sm leading-6 text-slate-600">持有链接的人无需登录即可查看已分享的 {link.answer_count} 条回答。</p>
            {url ? <div className="mt-3 flex flex-wrap items-center gap-2">
              <input ref={linkInput} aria-label="分享链接" readOnly value={url} onFocus={event => event.currentTarget.select()} className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700" />
              <button type="button" className="primary-button inline-flex items-center gap-1.5" onClick={() => void copy()}>
                {copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "已复制" : "复制链接"}
              </button>
              <a href={url} target="_blank" rel="noreferrer" aria-label="打开访客页面" className="secondary-button inline-flex size-10 items-center justify-center !p-0"><ExternalLink size={15} /></a>
            </div> : <p className="mt-3 text-sm text-amber-700">当前服务器无法重新读取原链接。可以撤销后创建新链接。</p>}
          </>}
          {state && !link && <>
            <p className="text-sm leading-6 text-slate-600">持有链接的人无需登录即可查看你选中的回答正文。请展开检查是否含有敏感信息。新回复不会自动加入分享。</p>
            {state.answers.length ? <fieldset className="mt-4 min-w-0 space-y-2" disabled={busy}>
              <legend className="mb-2 text-xs font-semibold text-slate-500">选择回答（{selection.size}/{state.answers.length}）</legend>
              {state.answers.map((answer, index) => (
                <div key={answer.id} className="flex items-start gap-2 rounded-lg border border-slate-200 py-2 pl-3 pr-2">
                  <input type="checkbox" aria-label={`分享回答 ${index + 1}`} checked={selection.has(answer.id)}
                    onChange={() => toggleAnswer(answer.id)} className="mt-1 size-4 shrink-0 accent-blue-600" />
                  <details className="min-w-0 flex-1">
                    <summary className="cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap text-sm text-slate-700">{answer.content.trim().replace(/\s+/g, " ").slice(0, 120)}</summary>
                    <p className="mt-2 whitespace-pre-wrap break-words border-t border-slate-100 pt-2 text-xs leading-6 text-slate-600">{answer.content}</p>
                  </details>
                </div>
              ))}
            </fieldset> : <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">这个会话还没有可分享的回答。</p>}
          </>}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-3">
          {link ? <button type="button" className="secondary-button text-rose-700" disabled={busy} onClick={() => void revoke()}>{busy ? "撤销中…" : "撤销分享"}</button>
            : <button type="button" className="primary-button" disabled={busy || !state?.preview_revision || !selection.size || Boolean(error)}
                onClick={() => void publish()}>{busy ? "创建中…" : "创建分享链接"}</button>}
        </footer>
      </div>
    </dialog>
  );
}
