"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, BookPlus, CircleAlert, CloudUpload, FileText, Loader2, Users, X } from "lucide-react";
import { importBook, maxBookMB } from "@/lib/reading-api";

const categoriesDefault = ["软件开发", "系统架构", "人工智能", "产品设计", "业务实践", "其他"];
const field = "mt-2 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm font-normal text-slate-900 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50";
const secondary = "rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-600 shadow-sm hover:bg-slate-50 disabled:opacity-50";

function fileSize(bytes: number) {
  return bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + " MB" : Math.ceil(bytes / 1024) + " KB";
}

export function ImportDialog({ categories, close }: { categories: string[]; close: () => void }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const busy = progress !== null;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => { pending.current?.abort(); element.close(); };
  }, []);

  function choose(files: FileList | null) {
    if (!files?.length || busy) return;
    const next = files[0];
    if (files.length !== 1 || !/\.pdf$/i.test(next.name) || !next.size || next.size > maxBookMB * 1024 ** 2) {
      setFile(null);
      setError(files.length !== 1 ? "每次只能导入一本书。" : !next.size ? "文件为空，请重新选择。" :
        !/\.pdf$/i.test(next.name) ? "请选择 PDF 格式的文件。" : `文件超过 ${maxBookMB} MB，请压缩后重试。`);
      return;
    }
    setError("");
    setFile(next);
    setTitle(next.name.replace(/\.pdf$/i, "").slice(0, 160));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || pending.current) return;
    const body = new FormData(event.currentTarget);
    body.set("file", file);
    const controller = pending.current = new AbortController();
    setProgress(0);
    setError("");
    try {
      const book = await importBook(body, controller.signal, setProgress);
      if (!controller.signal.aborted) router.push("/reading?book=" + book.id);
    } catch (ex) {
      if (controller.signal.aborted) return;
      pending.current = null;
      setProgress(null);
      setError((ex as Error).message);
    }
  }

  return <dialog ref={dialog} aria-labelledby="book-import-title" aria-describedby="book-visibility"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}
    className="m-auto max-h-[94dvh] w-[min(94vw,552px)] overflow-hidden rounded-2xl bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/35 backdrop:backdrop-blur-[3px]">
    <form className="flex max-h-[94dvh] flex-col" onSubmit={submit}>
      <div className="flex shrink-0 items-center gap-3 px-5 pb-4 pt-5 sm:px-7 sm:pt-6">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-600"><BookPlus size={21}/></span>
        <h2 id="book-import-title" className="text-lg font-semibold tracking-tight">导入公司书库</h2>
        <button type="button" disabled={busy} aria-label="关闭" onClick={close}
          className="ml-auto grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40"><X size={18}/></button>
      </div>
      <div className="workspace-scroll min-h-0 space-y-5 overflow-y-auto px-5 pb-5 pt-1 sm:px-7 sm:pb-6">
        <div>
          <input hidden ref={picker} type="file" accept=".pdf,application/pdf" aria-label="选择 PDF 文件"
            onChange={event => { choose(event.currentTarget.files); event.currentTarget.value = ""; }}/>
          <button type="button" disabled={busy} onClick={() => picker.current?.click()}
            onDragOver={event => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); choose(event.dataTransfer.files); }}
            className={`group flex min-h-32 w-full flex-col items-center justify-center gap-3 rounded-xl border p-4 transition [&>*]:pointer-events-none ${dragging
              ? "border-blue-500 bg-blue-100" : file ? "border-blue-200 bg-blue-50/50" : "border-dashed border-blue-300 bg-blue-50/40 hover:border-blue-500 hover:bg-blue-50"}`}>
            {file ? <>
              <span className="flex w-full items-center gap-3 text-left">
                <span className="grid h-12 w-10 shrink-0 place-items-center rounded-lg bg-white text-red-500 shadow-sm ring-1 ring-slate-200/60"><FileText size={22}/></span>
                <span className="min-w-0 flex-1">
                  <span title={file.name} className="block truncate text-sm font-medium">{file.name}</span>
                  <span className="mt-1 block text-xs text-slate-500">PDF · {fileSize(file.size)}</span>
                </span>
                {!busy && <span className="shrink-0 text-xs font-medium text-blue-700 group-hover:underline">更换文件</span>}
              </span>
              {busy && <span className="w-full">
                <span className="mb-2 flex justify-between text-xs text-blue-700" role="status"><span>{progress === 100 ? "正在校验 PDF…" : "正在上传…"}</span>{progress}%</span>
                <span className="block h-1.5 overflow-hidden rounded-full bg-blue-100"><span className="block h-full rounded-full bg-blue-600 transition-all" style={{ width: progress + "%" }}/></span>
              </span>}
            </> : <>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-white text-blue-600 shadow-sm ring-1 ring-blue-100"><CloudUpload size={22}/></span>
              <span className="text-sm text-slate-700"><span className="hidden sm:inline">拖放 PDF 到这里，或</span><span className="font-semibold text-blue-600">点击选择文件</span>
                <span className="mt-1 block text-xs text-slate-500">仅支持 PDF，单个文件最大 {maxBookMB} MB</span>
              </span>
            </>}
          </button>
          {error && <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs leading-5 text-rose-700"><CircleAlert size={14} className="mt-0.5 shrink-0"/>{error}</p>}
        </div>
        <fieldset className="grid min-w-0 grid-cols-1 gap-4 text-sm font-medium text-slate-700 sm:grid-cols-[1.5fr_1fr]" disabled={busy}>
          <label className="min-w-0">书名
            <input className={field} name="title" placeholder="默认使用文件名" required value={title} maxLength={160} onChange={e => setTitle(e.target.value)}/>
          </label>
          <label className="min-w-0">类型
            <input className={field} name="category" required list="book-types" placeholder="选择或输入类型" value={category} maxLength={40} onChange={e => setCategory(e.target.value)}/>
          </label>
          <datalist id="book-types">{Array.from(new Set([...categoriesDefault, ...categories])).map(c => <option key={c} value={c}/>)}</datalist>
          <label className="min-w-0 sm:col-span-2">
            <span className="flex items-center">简介<span className="ml-1.5 text-xs font-normal text-slate-400">选填</span>
              <span className="ml-auto text-xs font-normal tabular-nums text-slate-400">{description.length} / 2000</span>
            </span>
            <textarea className={field + " min-h-20 resize-y"} name="description" rows={3} maxLength={2000} value={description}
              onChange={e => setDescription(e.target.value)} placeholder="介绍这本书的主要内容和适合的读者"/>
          </label>
        </fieldset>
        <p id="book-visibility" className="flex items-start gap-2 text-xs leading-5 text-slate-500">
          <Users size={15} className="mt-0.5 shrink-0"/>全公司员工都能阅读原文件，请确认你有权共享。进度按个人保存。
        </p>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-4 sm:px-7">
        {busy ? <button type="button" className={secondary} disabled={progress === 100} onClick={() => {
          pending.current?.abort(); pending.current = null; setProgress(null);
        }}>取消上传</button> : <button type="button" className={secondary} onClick={close}>取消</button>}
        <button type="submit" className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
          disabled={busy || !file || !title.trim() || !category.trim()}>
          {busy ? <><Loader2 size={16} className="animate-spin"/>正在导入</> : <>导入并阅读<ArrowRight size={16}/></>}
        </button>
      </div>
    </form>
  </dialog>;
}
