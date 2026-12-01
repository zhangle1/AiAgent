"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Circle, Diamond, Hand, Minus, MousePointer2, PenLine, PencilRuler, Redo2, Square, Trash2, Type, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { drawShape, drawingHeight, drawingWidth, exportDrawing, hitShape, shapeBounds, type Point, type Shape } from "@/lib/chat-drawing";

const tools = [
  { id: "select", label: "选择", icon: MousePointer2 },
  { id: "hand", label: "平移", icon: Hand },
  { id: "rectangle", label: "矩形", icon: Square },
  { id: "diamond", label: "菱形", icon: Diamond },
  { id: "ellipse", label: "椭圆", icon: Circle },
  { id: "arrow", label: "箭头", icon: ArrowUpRight },
  { id: "line", label: "直线", icon: Minus },
  { id: "pen", label: "画笔", icon: PenLine },
  { id: "text", label: "文字", icon: Type },
] as const;
const palette = [
  ["墨黑", "#0f172a"], ["蓝色", "#2563eb"], ["青色", "#0f766e"],
  ["橙色", "#c2410c"], ["紫色", "#7e22ce"],
] as const;

type Tool = (typeof tools)[number]["id"];
type History = { past: Shape[][]; present: Shape[]; future: Shape[][] };
type Gesture =
  | { kind: "draw"; pointerId: number; shape: Shape }
  | { kind: "move"; pointerId: number; origin: Point; shape: Shape; index: number; bounds: ReturnType<typeof shapeBounds>; preview: Shape }
  | { kind: "pan"; pointerId: number; x: number; y: number; left: number; top: number };

export function ChatDrawingDialog({ onClose, onSave, attachmentFull, imageNote }: {
  onClose: () => void;
  onSave: (file: File, signal: AbortSignal) => Promise<void>;
  attachmentFull: boolean;
  imageNote?: string;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const request = useRef<AbortController | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState<string>(palette[0][1]);
  const [history, setHistory] = useState<History>({ past: [], present: [], future: [] });
  const [selected, setSelected] = useState<number | null>(null);
  const [preview, setPreview] = useState<Shape | null>(null);
  const [textPoint, setTextPoint] = useState<Point | null>(null);
  const [text, setText] = useState("");
  const [zoom, setZoom] = useState(100);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const shapes = history.present;

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      request.current?.abort();
      element?.close();
    };
  }, []);

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.setTransform(1.5, 0, 0, 1.5, 0, 0);
    context.clearRect(0, 0, drawingWidth, drawingHeight);
    const moving = gesture.current?.kind === "move";
    shapes.forEach((shape, index) => drawShape(context, moving && selected === index && preview ? preview : shape));
    if (preview && !moving) drawShape(context, preview);
    const highlighted = selected !== null ? (moving ? preview : shapes[selected]) : null;
    if (highlighted) {
      const bounds = shapeBounds(context, highlighted);
      context.strokeStyle = "#0d9488";
      context.lineWidth = 1.5;
      context.setLineDash([5, 4]);
      context.strokeRect(bounds.left - 6, bounds.top - 6, bounds.right - bounds.left + 12, bounds.bottom - bounds.top + 12);
      context.setLineDash([]);
    }
  }, [preview, selected, shapes]);

  function commit(next: Shape[]) {
    setHistory((current) => ({ past: [...current.past.slice(-39), current.present], present: next, future: [] }));
    setError("");
  }

  function undo() {
    setHistory((current) => {
      if (!current.past.length) return current;
      return { past: current.past.slice(0, -1), present: current.past[current.past.length - 1], future: [current.present, ...current.future] };
    });
    setSelected(null);
  }

  function redo() {
    setHistory((current) => {
      if (!current.future.length) return current;
      return { past: [...current.past, current.present], present: current.future[0], future: current.future.slice(1) };
    });
    setSelected(null);
  }

  function removeSelected() {
    if (selected === null) return;
    commit(shapes.filter((_, index) => index !== selected));
    setSelected(null);
  }

  function changeTool(next: Tool) {
    setTool(next);
    setTextPoint(null);
    setSelected(null);
  }

  function addText() {
    if (!textPoint || !text.trim()) return;
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const shape: Shape = { kind: "text", color, points: [textPoint], text: text.trim() };
    const bounds = shapeBounds(context, shape);
    shape.points[0] = {
      x: Math.max(0, textPoint.x - Math.max(0, bounds.right - drawingWidth)),
      y: Math.max(18, Math.min(drawingHeight - 18, textPoint.y)),
    };
    commit([...shapes, shape]);
    setText("");
    setTextPoint(null);
    canvas.current?.focus({ preventScroll: true });
  }

  function getPoint(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(drawingWidth, (event.clientX - rect.left) * drawingWidth / rect.width)),
      y: Math.max(0, Math.min(drawingHeight, (event.clientY - rect.top) * drawingHeight / rect.height)),
    };
  }

  function startGesture(event: PointerEvent<HTMLCanvasElement>) {
    if (request.current || textPoint || gesture.current || event.button !== 0) return;
    const point = getPoint(event);
    const pointerId = event.pointerId;
    event.currentTarget.focus({ preventScroll: true });
    if (tool === "text") {
      setTextPoint(point);
      setText("");
      return;
    }
    if (tool === "hand") {
      if (!viewport.current) return;
      gesture.current = { kind: "pan", pointerId, x: event.clientX, y: event.clientY, left: viewport.current.scrollLeft, top: viewport.current.scrollTop };
    } else if (tool === "select") {
      const context = event.currentTarget.getContext("2d");
      if (!context) return;
      let index = shapes.length - 1;
      while (index >= 0 && !hitShape(context, shapes[index], point)) index--;
      setSelected(index >= 0 ? index : null);
      if (index < 0) return;
      const shape = shapes[index];
      gesture.current = { kind: "move", pointerId, origin: point, shape, index, bounds: shapeBounds(context, shape), preview: shape };
      setPreview(shape);
    } else {
      const shape: Shape = { kind: tool, color, points: [point] };
      gesture.current = { kind: "draw", pointerId, shape };
      setPreview(shape);
    }
    event.currentTarget.setPointerCapture(pointerId);
  }

  function moveGesture(event: PointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (current.kind === "pan") {
      viewport.current?.scrollTo(current.left + current.x - event.clientX, current.top + current.y - event.clientY);
      return;
    }
    const point = getPoint(event);
    if (current.kind === "move") {
      const dx = Math.max(-current.bounds.left, Math.min(drawingWidth - current.bounds.right, point.x - current.origin.x));
      const dy = Math.max(-current.bounds.top, Math.min(drawingHeight - current.bounds.bottom, point.y - current.origin.y));
      current.preview = { ...current.shape, points: current.shape.points.map(({ x, y }) => ({ x: x + dx, y: y + dy })) };
      setPreview(current.preview);
      return;
    }
    const points = current.shape.points;
    if (current.shape.kind === "pen") {
      const last = points[points.length - 1];
      if (Math.hypot(point.x - last.x, point.y - last.y) < 1.5) return;
      points.push(point);
    } else {
      points[1] = point;
    }
    setPreview({ ...current.shape });
  }

  function finishGesture(event: PointerEvent<HTMLCanvasElement>, cancelled = false) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!cancelled) moveGesture(event);
    gesture.current = null;
    setPreview(null);
    if (cancelled) return;
    if (current.kind === "move" && current.preview.points.some((point, index) => {
      const start = current.shape.points[index];
      return point.x !== start.x || point.y !== start.y;
    })) {
      commit(shapes.map((shape, index) => index === current.index ? current.preview : shape));
    } else if (current.kind === "draw") {
      const { shape } = current;
      const [start, end = start] = shape.points;
      const dx = Math.abs(end.x - start.x);
      const dy = Math.abs(end.y - start.y);
      const connector = shape.kind === "line" || shape.kind === "arrow";
      if (shape.kind === "pen" || (connector ? Math.hypot(dx, dy) >= 4 : dx >= 4 && dy >= 4)) commit([...shapes, shape]);
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLDialogElement>) {
    if (saving || gesture.current || event.nativeEvent.isComposing || event.target instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
      event.preventDefault();
      if (key === "y" || event.shiftKey) redo(); else undo();
    } else if ((key === "backspace" || key === "delete") && selected !== null) {
      event.preventDefault();
      removeSelected();
    }
  }

  async function save() {
    if (request.current || gesture.current || attachmentFull || textPoint || !shapes.length) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError("");
    try {
      const file = await exportDrawing(shapes);
      controller.signal.throwIfAborted();
      await onSave(file, controller.signal);
      if (!controller.signal.aborted) onClose();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "保存绘图失败，请重试。");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const iconButton = "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-teal-600 disabled:opacity-35";
  const hint = tool === "text" ? "点击画布放置文字" : tool === "pen" ? "按住并拖动开始绘制" : tool === "select" || tool === "hand" ? "选择矩形、箭头或画笔开始绘制" : "在画布上拖动绘制";

  return createPortal(
    <dialog ref={dialog} aria-labelledby={title} onKeyDown={handleKeys} onCancel={(event) => {
      event.preventDefault();
      if (!request.current) onClose();
    }} className="fixed inset-0 m-auto h-[min(54rem,94dvh)] w-[min(74rem,96vw)] max-w-none overflow-hidden rounded-2xl border border-slate-200 p-0 shadow-2xl backdrop:bg-slate-950/50">
      <div className="flex h-full min-h-0 flex-col bg-white">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5 sm:px-5">
          <h2 id={title} className="flex items-center gap-2 text-sm font-semibold text-slate-900"><PencilRuler size={17} className="text-teal-700" />绘图</h2>
          <button type="button" disabled={saving} aria-label="关闭绘图" onClick={onClose} className={iconButton}><X size={18} /></button>
        </header>
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-200 px-3 py-2 sm:px-5">
          <div role="group" aria-label="绘图工具" className="flex flex-wrap gap-1">
            {tools.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" title={label} aria-label={label} aria-pressed={tool === id} disabled={saving}
                onClick={() => changeTool(id)} className={`${iconButton} ${tool === id ? "!bg-teal-100 !text-teal-900" : ""}`}><Icon size={17} /></button>
            ))}
          </div>
          <div role="group" aria-label="绘图颜色" className="flex gap-1">
            {palette.map(([name, value]) => (
              <button key={value} type="button" title={name} aria-label={name} aria-pressed={color === value} disabled={saving}
                className={`grid h-8 w-8 place-items-center rounded-full focus-visible:outline-teal-600 disabled:opacity-35 ${color === value ? "bg-slate-100 ring-1 ring-inset ring-slate-400" : "hover:bg-slate-100"}`}
                onClick={() => {
                  setColor(value);
                  if (selected !== null && shapes[selected]?.color !== value) commit(shapes.map((shape, index) => index === selected ? { ...shape, color: value } : shape));
                }}><span className="h-4 w-4 rounded-full" style={{ backgroundColor: value }} /></button>
            ))}
          </div>
          <div role="group" aria-label="编辑操作" className="flex gap-1">
            <button type="button" title="撤销" aria-label="撤销" disabled={saving || !history.past.length} className={iconButton} onClick={undo}><Undo2 size={17} /></button>
            <button type="button" title="重做" aria-label="重做" disabled={saving || !history.future.length} className={iconButton} onClick={redo}><Redo2 size={17} /></button>
            <button type="button" title="删除选中图形" aria-label="删除选中图形" disabled={saving || selected === null} className={iconButton} onClick={removeSelected}><Trash2 size={16} /></button>
          </div>
        </div>
        {textPoint && <form onSubmit={(event) => { event.preventDefault(); addText(); }} className="flex shrink-0 items-center gap-2 border-b border-teal-100 bg-teal-50 px-4 py-2">
          <input autoFocus aria-label="绘图文字" maxLength={40} value={text} onChange={(event) => setText(event.target.value)} placeholder="输入文字" className="min-w-0 flex-1 rounded-md border border-teal-200 bg-white px-2 py-1.5 text-sm outline-teal-600" />
          <button type="submit" disabled={!text.trim()} className="rounded-md px-2 py-1 text-sm font-medium text-teal-800 disabled:opacity-35">添加文字</button>
          <button type="button" onClick={() => setTextPoint(null)} className="rounded-md px-2 py-1 text-sm text-slate-600">取消文字</button>
        </form>}
        <div ref={viewport} className="min-h-0 flex-1 overflow-auto bg-slate-100 p-2 sm:p-4">
          <div className="relative overflow-hidden rounded-sm bg-white shadow-sm" style={{
            width: `${zoom}%`, aspectRatio: drawingWidth / drawingHeight,
            backgroundImage: "radial-gradient(#cbd5e1 1px, transparent 1px)", backgroundSize: "20px 20px",
          }}>
            {!shapes.length && !preview && !textPoint && <p aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-sm text-slate-500">{hint}</p>}
            <canvas ref={canvas} width={drawingWidth * 1.5} height={drawingHeight * 1.5} tabIndex={0} aria-label="绘图画布"
              onPointerDown={startGesture} onPointerMove={moveGesture} onPointerUp={(event) => finishGesture(event)}
              onPointerCancel={(event) => finishGesture(event, true)} onLostPointerCapture={(event) => finishGesture(event, true)}
              className={`relative block h-full w-full touch-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-600 ${tool === "hand" ? "cursor-grab active:cursor-grabbing" : tool === "select" ? "cursor-default" : tool === "text" ? "cursor-text" : "cursor-crosshair"}`} />
          </div>
        </div>
        {error && <p role="alert" className="shrink-0 bg-rose-50 px-4 py-2 text-xs text-rose-700">{error}</p>}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 sm:px-5">
          <div className="flex items-center gap-1" role="group" aria-label="画布缩放">
            <button type="button" aria-label="缩小画布" disabled={zoom <= 100 || saving} onClick={() => setZoom((value) => value - 25)} className={iconButton}><ZoomOut size={16} /></button>
            <button type="button" title="适应宽度" disabled={saving} onClick={() => setZoom(100)} className="w-12 rounded py-1 text-xs tabular-nums text-slate-600 hover:bg-slate-100">{zoom}%</button>
            <button type="button" aria-label="放大画布" disabled={zoom >= 250 || saving} onClick={() => setZoom((value) => value + 25)} className={iconButton}><ZoomIn size={16} /></button>
          </div>
          <p className="order-last w-full text-xs text-slate-500 sm:order-none sm:w-auto">{attachmentFull ? "当前草稿已有 4 张图片，请先移除一张。" : imageNote ?? "保存为 PNG，并添加到当前聊天草稿。"}</p>
          <div className="flex gap-2">
            <button type="button" disabled={saving} onClick={onClose} className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-40">取消</button>
            <button type="button" disabled={saving || attachmentFull || Boolean(textPoint) || !shapes.length} onClick={() => void save()}
              className="rounded-lg bg-teal-700 px-3 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-40">{saving ? "正在保存…" : "确认并添加"}</button>
          </div>
        </footer>
      </div>
    </dialog>,
    document.body,
  );
}
