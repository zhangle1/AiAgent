"use client";

import { useEffect, useState } from "react";
import { Download, Link2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { saveDocumentBlob } from "@/lib/code-repository-api";
import { getPublicSessionShare, type PublicSessionShare as PublicSessionShareData } from "@/lib/session-api";

export function PublicSessionShare({ token }: { token: string }) {
  const [share, setShare] = useState<PublicSessionShareData | null | undefined>(undefined);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getPublicSessionShare(token, controller.signal).then(value => {
      if (!controller.signal.aborted) setShare(value);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt, token]);

  function retry() {
    setShare(undefined);
    setError(false);
    setAttempt(value => value + 1);
  }

  function exportMarkdown() {
    if (!share) return;
    const answers = share.answers.map((answer, index) => `## 回答 ${index + 1}\n\n${answer}\n\n`);
    const markdown = new Blob(["# 坤伴会话分享\n\n", ...answers], { type: "text/markdown;charset=utf-8" });
    saveDocumentBlob(markdown, `kunbuddy-shared-session-${share.created_at.slice(0, 10)}.md`);
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 pb-12 pt-7 text-slate-900 sm:px-8 sm:pt-14">
      <div className="mx-auto w-full max-w-4xl">
        <header className="mb-5 flex items-start gap-2 sm:mb-7 sm:gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-blue-100 text-blue-700 sm:size-10"><Link2 size={19} /></span>
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold sm:text-2xl">坤伴会话分享</h1>
            {share && <p className="mt-1 text-xs text-slate-500">{share.answers.length} 条回答 · 只读</p>}
          </div>
          {share && <button type="button" onClick={exportMarkdown}
            className="secondary-button inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 text-xs sm:px-3 sm:text-sm">
            <Download size={15} aria-hidden="true" />
            导出 Markdown
          </button>}
        </header>
        {error ? <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm">
          <p role="alert">暂时无法读取分享。</p>
          <button type="button" onClick={retry} className="secondary-button mt-3">重试</button>
        </div> : share === null ? <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">分享链接无效或已撤销。</p>
          : share === undefined ? <p role="status" className="text-sm text-slate-500">正在打开分享…</p>
          : <div className="space-y-4 sm:space-y-5">
            {share.answers.map((answer, index) => <article key={index} aria-label={`回答 ${index + 1}`}
              className="min-w-0 rounded-xl border border-slate-200 bg-white px-4 py-4 shadow-sm sm:px-6">
              <div className="min-w-0 break-words text-sm leading-7 [&>blockquote]:my-3 [&>blockquote]:border-l-2 [&>blockquote]:border-slate-200 [&>blockquote]:pl-3 [&>h1]:my-3 [&>h1]:text-xl [&>h2]:my-3 [&>h2]:text-lg [&>h3]:my-3 [&>h3]:font-semibold [&>ol]:my-2 [&>ol]:list-decimal [&>ol]:pl-6 [&>p]:my-2 [&>pre]:my-3 [&>pre]:overflow-x-auto [&>pre]:rounded-lg [&>pre]:bg-slate-100 [&>pre]:p-3 [&>ul]:my-2 [&>ul]:list-disc [&>ul]:pl-6">
                <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
                  a: ({ children }) => <span className="text-slate-700">{children}</span>,
                  img: ({ alt }) => alt ? <span>{alt}</span> : null,
                  table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="border-collapse text-left [&_td]:border [&_td]:border-slate-200 [&_td]:px-2 [&_th]:border [&_th]:border-slate-200 [&_th]:bg-slate-50 [&_th]:px-2">{children}</table></div>,
                }}>{answer}</ReactMarkdown>
              </div>
            </article>)}
          </div>}
      </div>
    </main>
  );
}
