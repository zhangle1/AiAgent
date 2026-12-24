"use client";

import { Children, isValidElement, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minus, Plus, X } from "lucide-react";

function readChildrenText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(readChildrenText).join("");
  return "";
}

export function mermaidSourceFromPre(children: ReactNode): string | null {
  const child = Children.toArray(children)[0];
  if (!isValidElement(child)) return null;
  const props = child.props as { className?: string; children?: ReactNode };
  if (!props.className?.split(" ").includes("language-mermaid")) return null;
  const chart = readChildrenText(props.children).trim();
  return chart || null;
}

const readingStyle = "[&_svg]:mx-auto [&_svg]:h-auto [&_svg]:w-full [&_.node_rect]:!fill-blue-50 [&_.node_rect]:!stroke-blue-300 [&_.node_rect]:[rx:8px] [&_.node_polygon]:!fill-amber-50 [&_.node_polygon]:!stroke-amber-400 [&_rect.actor]:!fill-blue-50 [&_rect.actor]:!stroke-blue-300 [&_.edgeLabel_p]:!bg-white";

export function MermaidDiagram({ chart, reading = false }: { chart: string; reading?: boolean }) {
  const reactId = useId();
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(100);
  const preview = useRef<HTMLDivElement>(null);
  const title = !reading ? "Mermaid 图表" : /^sequenceDiagram\b/.test(chart) ? "交互时序图"
    : /^(flowchart|graph)\b/.test(chart) ? "流程图" : "图解";

  useEffect(() => {
    let cancelled = false;
    setSvg("");
    setError("");
    async function render() {
      try {
        if (reading && (chart.length > 12000 || /%%\s*\{|^---|^\s*(?:click|link|links|href)\s|<\/?[a-z][^>]*>|https?:\/\//im.test(chart))) {
          throw new Error("图解包含不支持的内容。");
        }
        const mermaid = (await import("mermaid")).default;
        if (cancelled) return;
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", suppressErrorRendering: true });
        const id = `aiagent-mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
        const result = await mermaid.render(id, chart);
        if (!cancelled) setSvg(result.svg);
      } catch (value) {
        if (!cancelled) setError(value instanceof Error ? value.message : "Mermaid 图表解析失败。");
      }
    }
    void render();
    return () => { cancelled = true; };
  }, [chart, reactId, reading]);

  useEffect(() => {
    if (!expanded) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    const trigger = preview.current;
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      trigger?.focus({ preventScroll: true });
    };
  }, [expanded]);

  if (error) {
    if (reading) return <details className="my-3 rounded-lg border border-zinc-200 p-3 text-xs text-slate-500">
      <summary className="cursor-pointer">{title}未能绘制，查看原文</summary>
      <div className="mt-2 whitespace-pre-wrap break-all">{chart}</div>
    </details>;
    return <div className="my-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><p>Mermaid 图表解析失败：{error}</p><pre className="mt-2 overflow-x-auto rounded bg-amber-100/70 p-2 text-xs leading-5"><code>{chart}</code></pre></div>;
  }
  if (!svg) return <div className="my-4 flex min-h-24 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-sm text-zinc-500">{reading ? "正在绘制" + title + "…" : "正在生成 Mermaid 图表…"}</div>;
  const expand = () => {
    setZoom(100);
    setExpanded(true);
  };
  const expandOnKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      expand();
    }
  };
  return <>
    <div ref={preview} role="button" tabIndex={0} aria-label={"点击全屏查看" + (reading ? title : " Mermaid 图表")} onClick={expand} onKeyDown={expandOnKeyboard} className="group relative my-4 cursor-zoom-in overflow-x-auto rounded-xl border border-zinc-200 bg-white p-3 outline-none transition hover:border-blue-300 focus-visible:ring-2 focus-visible:ring-blue-500">
      {reading && <div className="mb-3 flex items-center justify-between text-[13px] font-medium text-slate-700">
        {title}<span className="inline-flex items-center gap-1 text-xs font-normal text-blue-700"><Maximize2 size={13}/>放大查看</span>
      </div>}
      <div role="img" aria-label={title} className={reading ? readingStyle + " [&_svg]:max-h-[60vh]" : "[&_svg]:h-auto [&_svg]:min-w-max [&_svg]:max-w-none"} dangerouslySetInnerHTML={{ __html: svg }} />
      {!reading && <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-md bg-slate-900/75 px-2 py-1 text-[11px] text-white opacity-0 shadow-sm transition group-hover:opacity-100 group-focus-visible:opacity-100"><Maximize2 size={13}/>点击放大</span>}
    </div>
    {expanded && createPortal(<div role="dialog" aria-modal="true" aria-label={title + "全屏预览"} onMouseDown={() => setExpanded(false)} className="fixed inset-0 z-[70] grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div onMouseDown={(event) => event.stopPropagation()} className="flex h-full w-full max-w-[96vw] flex-col overflow-hidden rounded-2xl border border-white/15 bg-white shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-4 py-3"><span className="text-sm font-semibold text-zinc-800">{title}</span>
          {reading && <div className="flex items-center gap-2 text-sm text-slate-700">
            <button type="button" aria-label="缩小图解" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)} className="rounded-lg p-2 hover:bg-slate-100 disabled:opacity-40"><Minus size={16}/></button>
            <button type="button" aria-label="重置图解比例" onClick={() => setZoom(100)} className="w-12 tabular-nums">{zoom}%</button>
            <button type="button" aria-label="放大图解" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)} className="rounded-lg p-2 hover:bg-slate-100 disabled:opacity-40"><Plus size={16}/></button>
          </div>}
          <button type="button" autoFocus={reading} onClick={() => setExpanded(false)} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900" aria-label="关闭全屏预览"><X size={17}/></button></div>
        {reading ? <div className="workspace-scroll flex min-h-0 flex-1 overflow-auto p-3">
          <div role="img" aria-label={title + "全屏预览"} className={readingStyle + " m-auto shrink-0 [&_svg]:!max-w-none [&_svg]:!h-full"}
            style={{ width: zoom + "%", height: zoom + "%" }} dangerouslySetInnerHTML={{ __html: svg }} />
        </div> : <div role="img" aria-label="Mermaid 图表全屏预览" className="workspace-scroll min-h-0 flex-1 overflow-auto bg-zinc-50 p-6 [&_svg]:h-auto [&_svg]:min-w-max [&_svg]:max-w-none" dangerouslySetInnerHTML={{ __html: svg }} />}
      </div>
    </div>, document.body)}
  </>;
}
