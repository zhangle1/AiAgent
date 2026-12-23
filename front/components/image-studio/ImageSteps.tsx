import { useEffect, useRef, useState } from "react";
import { Check, Circle, LoaderCircle, Layers } from "lucide-react";
import type { ImageReport } from "./document";
import type { ImageProgress } from "./generation";

export function stepLabel(step: ImageProgress) {
  if (step.stage === "plan") return "分析画面需求与图层结构";
  if (step.stage === "edit") return "使用现有图层编辑";
  if (step.stage === "compose") return "合成图层与检查布局";
  return (step.stage === "check" ? "校验透明度与图片内容" : "正在生成") + " · " + step.report?.layers[step.index]?.name;
}

function Timer() {
  const [seconds, tick] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = setInterval(() => tick(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return <small>{seconds} 秒</small>;
}

export function ImageSteps({ step, report = step?.report, stopped, compact }: {
  step?: ImageProgress; report?: ImageReport; stopped?: string; compact?: boolean;
}) {
  const activeRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = activeRow.current;
    const body = row?.parentElement;
    if (!row || !body) return;
    const top = row.getBoundingClientRect().top - body.getBoundingClientRect().top;
    if (top < 0 || top + row.offsetHeight > body.clientHeight)
      body.scrollTop += top - Math.max(0, (body.clientHeight - row.offsetHeight) / 2);
  }, [step?.index, report]);
  if (!report && !step) return null;
  const count = report?.layers.length || 0;
  const completed = step ? step.thumbnails.length : count;
  const title = stopped || (step ? stepLabel(step) : "图层方案");
  const list = <div className="is-plan-body">
    {report ? <>
      <small>{report.source}</small>
      {report.summary && <div>{report.summary}</div>}
      {report.style && <small>画面风格 · {report.style}</small>}
    </> : <small>Codex 正在判断是否需要生图，并规划独立元素、位置和叠放顺序。</small>}
    {!!count && <div className="is-plan-track"><i style={{ width: completed / count * 100 + "%" }} /></div>}
    {report?.layers.map((part, i) => {
      const pending = step && i >= completed;
      const active = pending && step.index === i;
      return <div ref={active ? activeRow : undefined} className={"is-plan-step" + (active && !stopped ? " running" : "")} key={i}>
        {step?.thumbnails[i] ? <img src={step.thumbnails[i]} alt="" /> :
          !pending ? <Check /> : active && !stopped ? <LoaderCircle /> : <Circle />}
        <div>
          <strong>{i + 1}. {part.name}</strong>
          <small>{part.purpose}</small>
          {part.location && <small>{part.transparent ? "透明" : "铺底"} · {part.location}</small>}
        </div>
        <small>{!pending ? "完成" : active ? stopped ? "中止" : step.stage === "check" ? "校验中" : "生成中" : "待生成"}</small>
      </div>;
    })}
  </div>;
  const heading = <><Layers /><strong className="is-fill" title={title}>{title}</strong>
    {!!count && <span>{completed} / {count} 层</span>}{step && !stopped && <Timer />}</>;
  if (compact) return <details className="is-plan"><summary>{heading}</summary>{list}</details>;
  return <section className="is-plan"><header role="status">{heading}</header>{list}</section>;
}
