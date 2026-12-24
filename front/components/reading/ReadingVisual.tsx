import { Children, isValidElement, type ReactNode } from "react";

import { ChevronDown } from "lucide-react";
import { ReadingDiagram, validDiagram, type ReadingDiagramData } from "./ReadingDiagram";

type Bar = { label: string; value: number };
type Step = { label: string; detail: string };
type Concept = { label: string; term?: string; meaning: string; example: string; contrast?: string };
type Visual = { title: string; source: "原文" | "示意" } & (
  | ReadingDiagramData
  | { type: "concepts"; items: Concept[] }
  | { type: "bars"; unit: string; items: Bar[] }
  | { type: "steps"; items: Step[] }
);

const isText = (value: unknown, limit: number) =>
  typeof value === "string" && value.length <= limit && value.trim().length > 0;

function parseVisual(raw: string): Visual | null {
  if (raw.length > 12000) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!isText(data?.title, 80) || !["原文", "示意"].includes(data.source)) return null;
  if (data.type === "diagram") return validDiagram(data) ? data : null;
  if (!Array.isArray(data.items) || data.items.length < 2 || data.items.length > 10 ||
      !data.items.every((item: unknown) => item && typeof item === "object" && "label" in item && isText(item.label, 32))) return null;
  if (data.type === "concepts") return data.items.length <= 5 && data.items.every((item: Concept) =>
    isText(item.meaning, 160) && isText(item.example, 160) &&
    (item.term === undefined || isText(item.term, 64)) &&
    (item.contrast === undefined || isText(item.contrast, 160))) ? data : null;
  if (data.type === "steps" && data.items.length <= 6 && data.items.every((item: Step) => isText(item.detail, 160))) return data;
  if (data.type !== "bars" || typeof data.unit !== "string" || data.unit.length > 8) return null;
  const percent = /^[%％]$/.test(data.unit.trim());
  return data.items.every((item: Bar) => Number.isFinite(item.value) && item.value >= 0 && (!percent || item.value <= 100)) ? data : null;
}

function Concepts({ items }: { items: Concept[] }) {
  return <div className="divide-y divide-slate-100">
    {items.map(({ label, term, meaning, example, contrast }, index) =>
      <details key={index} open={index === 0} className="group/concept py-3 first:pt-0 last:pb-0">
        <summary className="cursor-pointer list-none rounded text-sm leading-6 focus-visible:outline-blue-500 [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-2">
            <strong className="font-semibold text-blue-700">{label}</strong>
            {term && <span className="text-xs text-slate-500">{term}</span>}
            <ChevronDown aria-hidden size={16} className="ml-auto shrink-0 text-slate-500 group-open/concept:rotate-180"/>
          </span>
          {meaning}
        </summary>
        <div className="mt-2 space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-[13px] leading-6 text-slate-700">
          <div><span className="mr-2 font-medium text-blue-700">例子</span>{example}</div>
          {contrast && <div><span className="mr-2 font-medium text-amber-800">辨析</span>{contrast}</div>}
        </div>
      </details>)}
  </div>;
}

function Bars({ items, unit }: { items: Bar[]; unit: string }) {
  const max = /^[%％]$/.test(unit.trim()) ? 100 : Math.max(...items.map(item => item.value)) || 1;
  return <div className="grid grid-cols-[fit-content(32%)_minmax(0,1fr)_fit-content(30%)] items-center gap-x-3 gap-y-2.5 text-xs tabular-nums">
    {items.map(({ label, value }, index) => <div key={index} className="col-span-full grid grid-cols-subgrid items-center">
      <span>{label}</span>
      <div aria-hidden="true" className="h-3.5 overflow-hidden rounded bg-zinc-100">
        <div className="h-full rounded bg-blue-500" style={{ width: (value / max * 100) + "%" }}/>
      </div>
      <span className="text-right font-medium">{value}{unit}</span>
    </div>)}
  </div>;
}

function Steps({ items }: { items: Step[] }) {
  return <div className="space-y-3">
    {items.map(({ label, detail }, index) => <div key={index} className="relative flex gap-3">
      {index < items.length - 1 && <div aria-hidden="true" className="absolute -bottom-3 left-3 top-6 w-px bg-blue-200"/>}
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-blue-50 text-xs font-semibold text-blue-700">{index + 1}</span>
      <div className="min-w-0 text-[13px] leading-6"><strong className="font-semibold">{label}</strong>
        <div className="leading-5 text-slate-600">{detail}</div>
      </div>
    </div>)}
  </div>;
}

// Only the reading assistant can opt into this renderer. Never interpret model text as markup.
export function readingVisualFromPre(children: ReactNode, streaming: boolean) {
  const child = Children.toArray(children)[0];
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child) ||
      !child.props.className?.split(" ").includes("language-reading-visual") ||
      typeof child.props.children !== "string") return null;
  const raw = child.props.children;
  const visual = parseVisual(raw);
  if (!visual) return streaming
    ? <div role="status" className="my-3 rounded-xl border border-zinc-200 p-4 text-xs text-slate-500">正在绘制图解…</div>
    : <details className="my-3 rounded-lg border border-zinc-200 p-3 text-xs text-slate-500">
        <summary className="cursor-pointer">图解数据不完整，查看原文</summary>
        <div className="mt-2 whitespace-pre-wrap break-all">{raw}</div>
      </details>;
  return <figure aria-label={visual.title} className="my-4 min-w-0 rounded-xl border border-zinc-200 bg-white p-4 text-slate-800 [overflow-wrap:anywhere]">
    <figcaption className="mb-3 flex items-start justify-between gap-2 text-[13px] font-medium leading-5">
      {visual.title}
      <span className="shrink-0 rounded bg-slate-100 px-1.5 text-[11px] font-normal text-slate-600">{visual.source}</span>
    </figcaption>
    {visual.type === "concepts" ? <Concepts items={visual.items}/> : visual.type === "diagram" ? <ReadingDiagram diagram={visual}/> : visual.type === "bars" ? <Bars items={visual.items} unit={visual.unit}/> : <Steps items={visual.items}/>}
  </figure>;
}
