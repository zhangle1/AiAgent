import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointer } from "react";
import {
  blocked,
  clamp,
  layer,
  patchLayer,
  placed,
  short,
  visible,
  type Artwork,
  type Sheet,
  type Tool,
  type Point,
} from "./document";
import { canvas, drawLayer, hit, paint, ready } from "./render";

export function Thumb({ art, width = 200 }: { art: Artwork; width?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    void ready(art)
      .then(() => {
        if (ref.current && alive) paint(ref.current, art);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [art]);
  return <canvas ref={ref} width={width} height={Math.max(1, Math.round((width * art.height) / art.width))} />;
}

type Props = {
  s: Sheet;
  art: Artwork;
  tool: Tool;
  ink: string;
  brush: number;
  compare: boolean;
  preview: boolean;
  update: (p: Partial<Sheet>) => void;
  edit: (art: Artwork, id?: string) => void;
  sample: (color: string) => void;
  choose: (tool: Tool) => void;
  notice: (v: string) => void;
  load: (file: File) => void;
  live: (a?: Artwork) => void;
  editText: () => void;
};
type Drag = {
  p: Point;
  start: Point;
  pan: Point;
  tool: Tool;
  id: string;
  art: Artwork;
  pixels?: HTMLCanvasElement;
  last: Point;
  resize: boolean;
  pointer: number;
};
export function Stage({
  s,
  art,
  tool,
  ink,
  brush,
  compare,
  preview,
  update,
  edit,
  sample,
  choose,
  notice,
  load,
  live,
  editText,
}: Props) {
  const area = useRef<HTMLDivElement>(null),
    board = useRef<HTMLCanvasElement>(null),
    prior = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState([1, 1]),
    [wipe, setWipe] = useState(50),
    [crop, setCrop] = useState<number[]>(),
    [hand, setHand] = useState(false);
  const drag = useRef<Drag | null>(null),
    version = useRef(s.revision);
  version.current = s.revision;
  const [temp, setTemp] = useState<Artwork>();
  const shown = temp || art,
    selected = shown.layers.find((l) => l.id === s.selected);
  const fit = Math.max(0.01, Math.min((size[0] - 88) / art.width, (size[1] - 92) / art.height, 1)),
    zoom = s.zoom || fit;
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([v]) => setSize([v.contentRect.width, v.contentRect.height]));
    observer.observe(area.current!);
    function down(e: KeyboardEvent) {
      if (e.code === "Space" && !(e.target as HTMLElement)?.closest("input,textarea,select,[contenteditable]")) {
        e.preventDefault();
        setHand(true);
      }
    }
    function up() {
      setHand(false);
    }
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", up);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", up);
    };
  }, []);
  useLayoutEffect(() => {
    if (board.current) paint(board.current, shown);
  }, [shown]);
  useEffect(() => {
    if (prior.current && s.base) paint(prior.current, s.base);
  }, [compare, s.base]);
  function point(e: ReactPointer) {
    const r = board.current!.getBoundingClientRect();
    return { x: Math.round((e.clientX - r.left) / zoom), y: Math.round((e.clientY - r.top) / zoom) };
  }
  function scale(factor: number) {
    update({ zoom: clamp(zoom * factor, 0.01, 12) });
  }
  function stroke(d: Drag, p: Point) {
    const ctx = d.pixels!.getContext("2d")!;
    ctx.globalCompositeOperation = d.tool === "erase" ? "destination-out" : "source-over";
    ctx.strokeStyle = ink;
    ctx.lineWidth = brush;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(d.last.x, d.last.y);
    ctx.lineTo(p.x + 0.001, p.y + 0.001);
    ctx.stroke();
    d.last = p;
    paint(board.current!, d.art, false, { id: d.id, canvas: d.pixels! });
  }
  function begin(e: ReactPointer<HTMLDivElement>) {
    if (drag.current || e.button === 2 || (e.target as HTMLElement).closest("button,input")) return;
    const action = hand || e.button === 1 ? "pan" : tool,
      p = point(e);
    const resize = (e.target as HTMLElement).dataset.resize === "1";
    if (action !== "pan" && (compare || preview)) return;
    if (action === "zoom") {
      scale(e.altKey ? 0.75 : 1.25);
      return;
    }
    if (action !== "pan" && !resize && (p.x < 0 || p.x >= art.width || p.y < 0 || p.y >= art.height)) return;
    if (action === "pick") {
      const rgb = board.current!.getContext("2d")!.getImageData(p.x, p.y, 1, 1).data;
      sample("#" + Array.from(rgb.slice(0, 3), (c) => c.toString(16).padStart(2, "0")).join(""));
      choose("move");
      return;
    }
    const d: Drag = {
      p,
      start: { x: e.clientX, y: e.clientY },
      pan: s.pan,
      tool: action,
      id: s.selected,
      art,
      last: p,
      resize,
      pointer: e.pointerId,
    };
    if (action === "move") {
      const l = resize ? selected : hit(art, p);
      update({ selected: l?.id || "" });
      if (!l || blocked(art, l)) return;
      d.id = l.id;
    } else if (action === "text" || action === "rect" || action === "ellipse") {
      const text = action === "text",
        font = clamp(Math.round(art.width / 18), 16, 100);
      const l = layer(action, {
        ...p,
        fill: ink,
        w: text ? Math.min(font * 7, art.width) : Math.max(1, Math.round(art.width * 0.24)),
        h: text ? font * 1.4 : Math.max(1, Math.round(art.height * 0.2)),
        size: font,
      });
      d.art = placed(art, l, s.selected);
      d.id = l.id;
      if (text) {
        edit(d.art, l.id);
        choose("move");
        editText();
        return;
      }
      setTemp(d.art);
    } else if (action === "brush" || action === "erase") {
      let l = selected;
      if (!l || l.kind !== "image" || blocked(art, l) || !visible(art, l)) {
        if (action === "erase") {
          notice("请选中可见且未锁定的像素层");
          return;
        }
        l = layer("image", { name: "画笔", w: art.width, h: art.height });
        d.art = placed(art, l, s.selected);
      }
      d.id = l.id;
      d.pixels = canvas(art.width, art.height);
      drawLayer(d.pixels.getContext("2d")!, {
        ...l,
        opacity: 100,
        blend: "source-over",
        brightness: 100,
        contrast: 100,
        saturation: 100,
        blur: 0,
      });
      d.art = patchLayer(d.art, l.id, { x: 0, y: 0, w: art.width, h: art.height, angle: 0 });
      stroke(d, p);
    }
    drag.current = d;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: ReactPointer) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (d.tool === "pan") {
      update({ pan: { x: d.pan.x + e.clientX - d.start.x, y: d.pan.y + e.clientY - d.start.y } });
      return;
    }
    const p = point(e),
      dx = p.x - d.p.x,
      dy = p.y - d.p.y;
    if (d.pixels) {
      stroke(d, p);
      return;
    }
    if (d.tool === "crop") {
      setCrop([Math.min(p.x, d.p.x), Math.min(p.y, d.p.y), Math.abs(dx), Math.abs(dy)]);
      return;
    }
    const l = d.art.layers.find((i) => i.id === d.id);
    if (!l) return;
    const patch =
      d.tool !== "move"
        ? { x: Math.min(d.p.x, p.x), y: Math.min(d.p.y, p.y), w: Math.max(1, Math.abs(dx)), h: Math.max(1, Math.abs(dy)) }
        : d.resize
          ? { w: Math.max(1, l.w + dx), h: Math.max(1, e.shiftKey ? Math.round((l.h * (l.w + dx)) / l.w) : l.h + dy) }
          : { x: l.x + dx, y: l.y + dy };
    const next = patchLayer(d.art, l.id, patch);
    setTemp(next);
    live(next);
  }
  function finish(e: ReactPointer) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    setTemp(undefined);
    live();
    setCrop(undefined);
    if (e.type !== "pointerup") {
      paint(board.current!, art);
      return;
    }
    if (d.tool === "pan") return;
    if (d.pixels) {
      const next = patchLayer(d.art, d.id, { src: d.pixels.toDataURL() });
      void ready(next)
        .then(() => {
          if (version.current === s.revision) edit(next, d.id);
        })
        .catch(() => notice("该画笔操作无法保存"));
      return;
    }
    if (d.tool === "crop") {
      if (!crop) return;
      const x = Math.max(0, crop[0]),
        y = Math.max(0, crop[1]),
        width = Math.min(art.width, crop[0] + crop[2]) - x,
        height = Math.min(art.height, crop[1] + crop[3]) - y;
      if (width > 0 && height > 0)
        edit({ ...art, width, height, layers: art.layers.map((l) => ({ ...l, x: l.x - x, y: l.y - y })) });
      choose("move");
      return;
    }
    if (temp) edit(temp, d.id);
    if (d.tool === "rect" || d.tool === "ellipse") choose("move");
  }
  return (
    <div
      className="is-stage"
      ref={area}
      onWheel={(e) => {
        if (!drag.current) scale(e.deltaY < 0 ? 1.12 : 1 / 1.12);
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
      }}
      onDragOver={(e) => e.preventDefault()}
      style={{
        cursor: hand || tool === "pan" ? "grab" : tool === "move" ? "default" : tool === "text" ? "text" : "crosshair",
      }}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => {
        if (selected?.kind === "text") editText();
      }}
    >
      <div
        className="is-board"
        style={{
          width: art.width * zoom,
          height: art.height * zoom,
          left: size[0] / 2 + s.pan.x,
          top: size[1] / 2 + s.pan.y,
        }}
      >
        <div className="is-caption">
          {short(s.path)}　{art.width} × {art.height}
        </div>
        <canvas ref={board} width={art.width} height={art.height} aria-label="设计画布" />
        {compare && s.base ? (
          <>
            <canvas
              ref={prior}
              width={s.base.width}
              height={s.base.height}
              style={{ clipPath: "inset(0 " + (100 - wipe) + "% 0 0)" }}
            />
            <i className="is-wipe" style={{ left: wipe + "%" }}>
              ↔
            </i>
            <input
              className="is-slider"
              type="range"
              aria-label="拖动对比"
              value={wipe}
              onChange={(e) => setWipe(+e.target.value)}
            />
          </>
        ) : (
          !preview &&
          selected &&
          tool === "move" &&
          visible(shown, selected) &&
          !blocked(shown, selected) &&
          selected.kind !== "group" && (
            <div
              className="is-outline"
              style={{
                left: selected.x * zoom,
                top: selected.y * zoom,
                width: selected.w * zoom,
                height: selected.h * zoom,
                transform: "rotate(" + selected.angle + "deg)",
              }}
            >
              <i data-resize="1" />
            </div>
          )
        )}
        {crop && (
          <div
            className="is-outline is-crop"
            style={{ left: crop[0] * zoom, top: crop[1] * zoom, width: crop[2] * zoom, height: crop[3] * zoom }}
          />
        )}
      </div>
      <div className="is-zoom">
        <button onClick={() => scale(0.8)}>−</button>
        <button onClick={() => update({ zoom: 1, pan: { x: 0, y: 0 } })}>{+(zoom * 100).toFixed(1)}%</button>
        <button onClick={() => scale(1.25)}>＋</button>
        <button onClick={() => update({ zoom: 0, pan: { x: 0, y: 0 } })}>适应</button>
      </div>
    </div>
  );
}
