"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type PointerEvent, type Ref } from "react";
import { Camera, ChevronLeft, ChevronRight, Crop as CropIcon, List, Minus, Plus, X } from "lucide-react";
import { Document, Outline, Page, pdfjs } from "react-pdf";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { usePdfWindow } from "./usePdfWindow";
import { pdfUrl, savePage } from "@/lib/reading-api";
import { captureRange, maxShots } from "@/lib/reading";
import type { Crop, ReadingBook } from "@/lib/reading-types";
import { deleteChatImage, uploadChatImage, type ChatImageAttachment } from "@/lib/chat-api";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
const options = { wasmUrl: "/pdfjs/wasm/", isEvalSupported: false };
const control = "inline-flex h-8 items-center justify-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40";
const numberField = "h-8 w-14 rounded-md border border-slate-200 bg-white text-center text-xs text-slate-900";
const primary = "inline-flex h-8 items-center justify-center gap-1 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40";

// Re-render from PDF coordinates. Display zoom, device pixel ratio and the surrounding UI never enter the image.
async function renderShot(pdf: PDFDocumentProxy, index: number, signal: AbortSignal, crop?: Crop) {
  const page = await pdf.getPage(index);
  signal.throwIfAborted();
  const area = crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2000 / Math.max(base.width * area.width, base.height * area.height), 10000 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width * area.width);
  canvas.height = Math.ceil(viewport.height * area.height);
  const task = page.render({ canvas, viewport, transform: [1,0,0,1,-viewport.width * area.x,-viewport.height * area.y] });
  const cancel = () => task.cancel();
  signal.addEventListener("abort", cancel);
  try {
    await task.promise;
    const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(data => data ? resolve(data) : reject(new Error("截图失败，请重试。")), "image/jpeg", 0.92));
    return new File([blob], "第" + index + "页" + (crop ? "选区" : "") + ".jpg", { type: blob.type });
  } finally {
    signal.removeEventListener("abort",cancel);
    canvas.width = canvas.height = 0;
  }
}

function usePosition(book: ReadingBook) {
  const [page, setPage] = useState(book.progress?.page ?? 1);
  const [status, setStatus] = useState("");
  const revision = useRef(book.progress?.revision ?? 0);
  const queue = useRef(Promise.resolve());
  const latest = useRef(0);
  const active = useRef(page);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useCallback((next: number) => {
    clearTimeout(pending.current);
    pending.current = undefined;
    const sequence = ++latest.current;
    setStatus("保存中…");
    queue.current = queue.current.then(async () => {
      if (sequence !== latest.current) return;
      const result = await savePage(book.id, next, revision.current);
      revision.current = result.revision;
      if (sequence === latest.current) setStatus("已保存至第 " + next + " 页");
    }).catch(ex => { if (sequence === latest.current) setStatus("未保存 · " + ex.message); });
  }, [book.id]);
  const visit = useCallback((next: number) => {
    if (active.current === next) return;
    active.current = next;
    setPage(next);
    setStatus("第 " + next + " 页 · 等待保存");
    clearTimeout(pending.current);
    pending.current = setTimeout(() => save(next), 320);
  }, [save]);
  useEffect(() => {
    const flush = () => { if (pending.current) save(active.current); };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [save]);
  return { page, visit, save, status };
}

export type ReadingCapture = { currentPage: () => void; upload: (files: File[]) => void };

export default function ReadingPdf({ book, controls, onBusy, onError, onPage, count, scope, disabledReason, onAttach, hidden, nextPage, inspector }: {
  controls: Ref<ReadingCapture>; onBusy: (busy: boolean) => void; onError: (error: string | null) => void;
  onPage: (page: number) => void; book: ReadingBook; count: number; scope: string; disabledReason: string; hidden: boolean; nextPage?: number; inspector: boolean;
  onAttach: (items: (ChatImageAttachment & { file: File })[]) => void;
}) {
  const { page, visit, save, status } = usePosition(book);
  useEffect(() => onPage(page), [onPage, page]);
  const [pdf,setPdf] = useState<PDFDocumentProxy>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState("");
  const [width,setWidth] = useState(500);
  const [zoom,setZoom] = useState(1);
  const [outline,setOutline] = useState(false);
  const [noOutline,setNoOutline] = useState(false);
  const [range,setRange] = useState(false);
  const [from,setFrom] = useState(String(page));
  const [to,setTo] = useState(String(page));
  const [cropping,setCropping] = useState(false);
  const [rect,setRect] = useState<Crop>();
  const pageWidth = Math.round(width * zoom);
  const { container, pages, totalHeight, minHeight, jump: go, refresh, measure } = usePdfWindow(pdf?.numPages ?? 0, pageWidth, page, visit);
  const start = useRef<{ x: number; y: number } | null>(null);
  const operation = useRef<AbortController | null>(null);
  const opened = useRef(false);
  useEffect(() => {
    const node = container.current!;
    const observer = new ResizeObserver(() => { if (node.clientWidth > 0) setWidth(Math.max(120, node.clientWidth - 32)); });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setBusy(""); setError("");
    return () => { operation.current?.abort(); operation.current = null; onBusy(false); };
  }, [scope, onBusy]);
  useEffect(() => {
    setFrom(String(page)); setTo(String(page)); setRect(undefined); setCropping(false);
    start.current = null;
  }, [page]);

  useImperativeHandle(controls, () => ({
    currentPage: () => void capture(page, page, undefined, undefined, true),
    upload: files => void capture(1, files.length, undefined, files, true),
  }));

  // Paste, drop and PDF rendering share one cancellable batch and the same ten slots.
  async function capture(first: number, last: number, crop?: Crop, files?: File[], fromChat = false) {
    if (operation.current) return;
    setError("");
    onError(null);
    const fail = fromChat ? onError : setError;
    if (disabledReason) return fail(disabledReason);
    if (!pdf && !files) return fail("正在打开 PDF，请稍后重试。");
    if (files && (!files.length || files.length + count > maxShots))
      return fail("每轮最多 10 张图片，还可添加 " + (maxShots - count) + " 张。");
    onBusy(true);
    const controller = operation.current = new AbortController();
    const { signal } = controller;
    const batch: (ChatImageAttachment & { file: File })[] = [];
    try {
      const pages = captureRange(first, last, files?.length ?? pdf!.numPages, count);
      for (const number of pages) {
        setBusy(`正在截取 ${batch.length + 1} / ${pages.length}`);
        const file = files ? files[number - 1] : await renderShot(pdf!, number, signal, crop);
        signal.throwIfAborted();
        batch.push({ ...await uploadChatImage(file, signal), file });
        signal.throwIfAborted();
      }
      onAttach(batch);
      if (fromChat) return;
      setCropping(false); setRect(undefined);
      if (range && last < Number(to)) setFrom(String(last + 1));
      else setRange(false);
    } catch (ex) {
      for (const item of batch) void deleteChatImage(item.id).catch(() => {});
      if (!signal.aborted) fail((ex as Error).message);
    } finally {
      if (controller === operation.current) { setBusy(""); operation.current = null; onBusy(false); }
    }
  }
  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(value, 1));
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
  }
  function draw(event: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const a = start.current, b = point(event);
    setRect({ x: Math.min(a.x,b.x), y: Math.min(a.y,b.y), width: Math.abs(a.x-b.x), height: Math.abs(a.y-b.y) });
  }
  const amount = Number(to) - Number(from) + 1;
  const left = maxShots - count;
  const split = left > 0 && amount > left && Number.isInteger(Number(from)) && Number.isInteger(Number(to)) && Number(from) > 0 && Number(to) <= book.pages;
  return <aside aria-label="PDF 阅读区" className={`min-h-0 min-w-0 flex-col border-l border-slate-200 bg-slate-100 lg:w-[48%] lg:shrink-0 ${inspector ? "hidden" : hidden ? "hidden lg:flex" : "flex w-full"}`}>
    <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white p-2 text-xs text-slate-600">
      <button className={control} disabled={!pdf} aria-label="书籍目录" title="书籍目录" onClick={() => setOutline(!outline)}><List size={15}/></button>
      <button className={control} aria-label="上一页" disabled={page <= 1 || !pdf} onClick={() => go(page-1)}><ChevronLeft size={15}/></button>
      <form onSubmit={event => { event.preventDefault(); (event.currentTarget.elements.namedItem("page") as HTMLInputElement).blur(); }}>
        <input aria-label="PDF 页码" key={page} className={numberField} type="number" min={1} max={book.pages} name="page" defaultValue={page} onBlur={event => {
          const next = event.currentTarget.valueAsNumber;
          if (!event.target.validity.valid || !Number.isInteger(next)) event.target.value = String(page);
          else go(next);
        }}/>
      </form>
      <span>/ {book.pages}</span>
      <button className={control} aria-label="下一页" disabled={!pdf || page >= book.pages} onClick={() => go(page+1)}><ChevronRight size={15}/></button>
      <div className="ml-auto flex items-center gap-1">
        <button className={control} aria-label="缩小" disabled={zoom <= 0.5} onClick={() => setZoom(zoom-.25)}><Minus size={13}/></button>
        <button title="适应宽度" className="w-11" onClick={() => setZoom(1)}>{Math.round(zoom*100)}%</button>
        <button className={control} aria-label="放大" disabled={zoom >= 3} onClick={() => setZoom(zoom+.25)}><Plus size={13}/></button>
      </div>
    </div>
    <div ref={container} aria-label="连续阅读书页" tabIndex={0} onScroll={refresh} className="workspace-scroll relative min-h-0 flex-1 overflow-auto overscroll-contain px-3 [overflow-anchor:none] [container-type:size]">
      <Document file={pdfUrl(book.id)} options={options} className="mx-auto w-fit" loading="正在打开 PDF…" error="无法打开 PDF，请重新加载。"
        onLoadSuccess={doc => {
          setPdf(doc);
          if (!opened.current) { opened.current = true; save(page); }
        }}
        onItemClick={({pageNumber}) => { go(pageNumber); setOutline(false); }}>
        {outline && <div className="sticky left-0 top-0 z-20 h-0" style={{width}}><div className="workspace-scroll max-h-64 overflow-auto rounded-lg border bg-white p-3 text-sm leading-7 text-blue-700 shadow-lg [&_ul]:pl-3">
          <button className="float-right" aria-label="关闭目录" onClick={() => setOutline(false)}><X size={16}/></button>
          <Outline onLoadSuccess={items => setNoOutline(!items?.length)} onLoadError={() => setNoOutline(true)} />
          {noOutline && <p>本书没有可用目录，请使用页码跳转。</p>}
        </div></div>}
        {pdf && <div className="relative" style={{ width: pageWidth, height: totalHeight, minHeight }}>
          {pages.map(sheet => <div key={sheet.number} data-pdf-page={sheet.number} aria-current={page === sheet.number ? "page" : undefined}
            className="absolute left-0 w-full bg-white shadow-sm" style={{ top: sheet.top, height: sheet.height }}>
            <div className="h-full overflow-hidden">
              <Page pageNumber={sheet.number} width={pageWidth} onLoadSuccess={measure}
                devicePixelRatio={Math.min(devicePixelRatio, 2, Math.sqrt(8_000_000 / (pageWidth * sheet.height)))}
              loading={"正在渲染第 " + sheet.number + " 页…"} error="此页渲染失败" renderAnnotationLayer={false} renderTextLayer={!cropping || page !== sheet.number}/>
            </div>
            {sheet.number < book.pages && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full h-6 select-none text-center text-[11px] leading-6 tabular-nums text-slate-500">{sheet.number} / {book.pages}</div>}
            {cropping && page === sheet.number && <div className="absolute inset-0 z-10 touch-none cursor-crosshair select-none overflow-hidden" aria-label="拖动框选书页"
            onPointerDown={event => { if (!busy) { event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event); setRect(undefined); } }}
            onPointerMove={draw} onPointerUp={event => { draw(event); start.current = null; }} onPointerCancel={() => { start.current = null; }}>
            {rect && <div className="absolute border-2 border-blue-600 bg-blue-500/10 shadow-[0_0_0_9999px_rgba(15,23,42,0.28)]" style={{ left: rect.x*100+"%", top: rect.y*100+"%", width: rect.width*100+"%", height:rect.height*100+"%" }}/>}
            </div>}
          </div>)}
        </div>}
      </Document>
    </div>
    <div className="space-y-2 border-t border-slate-200 bg-white p-3 text-xs text-slate-600 lg:pr-20">
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {busy ? <div role="status" className="flex items-center justify-between">{busy}<button className={control} onClick={() => operation.current?.abort()}>取消</button></div>
      : cropping ? <div className="flex flex-wrap items-center gap-2">拖动选取图表或段落
        <button className={primary} disabled={!rect || rect.width < .008 || rect.height < .008} onClick={() => void capture(page,page,rect)}>加入聊天</button>
        <button className={control} onClick={() => { setCropping(false); setRect(undefined); }}>取消</button>
      </div> : range ? <>
        <div className="flex flex-wrap items-center gap-1.5">第
          <input type="number" min={1} max={book.pages} aria-label="起始页" className={numberField} value={from} onChange={e => setFrom(e.target.value)}/>至
          <input type="number" min={1} max={book.pages} aria-label="结束页" className={numberField} value={to} onChange={e => setTo(e.target.value)}/>页
          <button className={primary} disabled={!left} onClick={() => void capture(Number(from),split ? Number(from)+left-1 : Number(to))}>{!left ? "已满 10 张" : split ? `先截 ${from}–${Number(from)+left-1} 页` : "加入聊天"}</button>
          <button className={control} onClick={() => { setRange(false); setError(""); }}>取消</button>
        </div>
        <p className={split || !left ? "text-amber-700" : ""}>{!left ? "已满 10 张，请先发送或移除截图。" : split ? `含首尾共 ${amount} 页，每轮限 10 张。发送后可继续截取剩余页。` : `含首尾，每页一张。本轮还可添加 ${left} 张。`}</p>
      </> : <div className="flex flex-wrap items-center gap-2">
        <button className={primary} disabled={!pdf || !left} onClick={() => void capture(page,page)}><Camera size={14}/>截取本页</button>
        <button className={control} disabled={!pdf} onClick={() => { setRange(true); setError(""); }}>按页截取</button>
        <button className={control} disabled={!pdf || !left} onClick={() => { setCropping(true); setError(""); }}><CropIcon size={13}/>框选</button>
        {nextPage && nextPage <= book.pages && !count && <button className={control} disabled={!pdf} onClick={() => {
          go(nextPage); void capture(nextPage,nextPage);
        }}>接着截第 {nextPage} 页</button>}
        <span className="ml-auto">{count} / 10 张</span>
      </div>}
      <div className="flex items-center justify-between gap-2 pr-12 lg:pr-0"><span role="status" className={status.startsWith("未保存") ? "text-rose-700" : "text-slate-500"}>{status}</span>
        <button className="shrink-0 text-blue-700" disabled={!pdf} onClick={() => save(page)}>下次从此页继续</button>
      </div>
    </div>
  </aside>;
}
