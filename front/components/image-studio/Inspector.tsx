import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Folder,
  FolderPlus,
  ImageIcon,
  Lock,
  Plus,
  Trash2,
  Type,
  Unlock,
} from "lucide-react";
import {
  arranged,
  blends,
  blocked,
  clamp,
  family,
  fonts,
  layer,
  patchLayer,
  placed,
  uid,
  type Artwork,
  type Kind,
  type Layer,
  type Sheet,
} from "./document";

export function Inspector({
  s,
  edit,
  select,
  ink,
  setInk,
  notice,
  resize,
  redraw,
}: {
  s: Sheet;
  edit: (a: Artwork, id?: string) => void;
  select: (id: string) => void;
  ink: string;
  setInk: (v: string) => void;
  notice: (v: string) => void;
  resize: () => void;
  redraw: () => void;
}) {
  const a = s.art,
    l = a.layers.find((x) => x.id === s.selected);
  const [imagesOnly, setImagesOnly] = useState(false);
  const imageCount = a.layers.filter(x => x.kind === "image" && x.src).length;
  const [add, setAdd] = useState(false),
    [adjust, setAdjust] = useState(false);
  function change(p: Partial<Layer>) {
    if (l && !blocked(a, l)) edit(patchLayer(a, l.id, p));
  }
  function create(kind: Kind) {
    const size = clamp(Math.round(a.width / 20), 14, 96);
    const item = layer(kind, {
      x: kind === "image" ? 0 : Math.round(a.width * 0.25),
      y: kind === "image" ? 0 : Math.round(a.height * 0.3),
      w: kind === "image" ? a.width : Math.max(1, Math.round(a.width * 0.5)),
      h: kind === "image" ? a.height : Math.max(1, Math.round(a.height * 0.3)),
      size,
      fill: ink,
    });
    setAdd(false);
    edit(placed(a, item, s.selected), item.id);
  }
  function reorder(id: string, target: string) {
    const src = a.layers.find((x) => x.id === id),
      dest = a.layers.find((x) => x.id === target);
    if (!src || blocked(a, src) || family(a, id).has(target) || (dest && blocked(a, dest, dest.kind === "group"))) return;
    const parent = dest?.kind === "group" ? target : dest?.parent || "";
    const layers = a.layers.filter((x) => x.id !== id);
    layers.splice(dest ? layers.indexOf(dest) + 1 : layers.length, 0, { ...src, parent });
    edit({ ...a, layers }, id);
  }
  function shift(d: number) {
    if (!l) return;
    const siblings = a.layers.filter((x) => x.parent === l.parent),
      next = siblings[siblings.indexOf(l) + d];
    if (next) edit({ ...a, layers: a.layers.map((x) => (x === next ? l : x === l ? next : x)) });
  }
  function duplicate() {
    if (!l) return;
    const ids = family(a, l.id),
      newIds = new Map([...ids].map((id) => [id, uid()]));
    const copies = a.layers
      .filter((x) => ids.has(x.id))
      .map((x) => ({
        ...x,
        id: newIds.get(x.id)!,
        parent: newIds.get(x.parent) || x.parent,
        name: x.name + " 副本",
        locked: false,
        x: x.x + 16,
        y: x.y + 16,
      }));
    edit({ ...a, layers: [...a.layers, ...copies] }, newIds.get(l.id));
  }
  function field(
    key: "x" | "y" | "w" | "h" | "size" | "angle" | "opacity" | "brightness" | "contrast" | "saturation" | "blur",
    name: string,
    min = -32768,
    max = 32768,
  ) {
    if (!l) return null;
    return (
      <label>
        {name}
        <input
          type="number"
          min={min}
          max={max}
          value={l[key]}
          onChange={(e) => change({ [key]: clamp(+e.target.value, min, max) })}
        />
      </label>
    );
  }
  const locked = !l || blocked(a, l);
  const color = (v: string) => {
    setInk(v);
    if (l && !locked && ["text", "rect", "ellipse"].includes(l.kind)) change({ fill: v });
  };
  return (
    <div className="is-inspector">
      <div className="is-section">
        <strong>颜色</strong>
        <div className="is-row is-colors">
          <input aria-label="前景色" type="color" value={ink} onChange={(e) => color(e.target.value)} />
          <code>{ink.toUpperCase()}</code>
          {["#141619", "#ffffff", "#8b96a9", "#2864ff", "#24bd99", "#ffbb4f", "#fa6257", "#9957f1"].map((c) => (
            <button title={c} key={c} style={{ background: c }} onClick={() => color(c)} />
          ))}
        </div>
      </div>
      <div className="is-section">
        <div className="is-row">
          <button className={!adjust ? "active" : ""} onClick={() => setAdjust(false)}>
            属性
          </button>
          <button className={adjust ? "active" : ""} onClick={() => setAdjust(true)}>
            调整
          </button>
          <span className="is-fill" />
          <button onClick={resize}>画布尺寸</button>
        </div>
        {!l ? (
          <p>
            {a.width} × {a.height} px　RGB / 8
          </p>
        ) : (
          <fieldset disabled={locked} className="is-fields">
            <label className="wide">
              名称
              <input value={l.name} onChange={(e) => change({ name: e.target.value })} maxLength={90} />
            </label>
            {l.kind !== "group" &&
              (adjust ? (
                <>
                  {field("brightness", "亮度", 0, 300)}
                  {field("contrast", "对比度", 0, 300)}
                  {field("saturation", "饱和度", 0, 300)}
                  {field("blur", "模糊", 0, 64)}
                  <button
                    className="wide"
                    onClick={() => change({ brightness: 100, contrast: 100, saturation: 100, blur: 0 })}
                  >
                    还原调整
                  </button>
                </>
              ) : (
                <>
                  {field("x", "X")}
                  {field("y", "Y")}
                  {field("w", "宽", 1)}
                  {field("h", "高", 1)}
                  {field("angle", "旋转", -360, 360)}
                  {field("opacity", "不透明度", 0, 100)}
                  {l.kind === "text" && (
                    <>
                      <textarea
                        className="wide"
                        aria-label="文字内容"
                        rows={2}
                        maxLength={8000}
                        value={l.text}
                        onChange={(e) => change({ text: e.target.value })}
                      />
                      <select aria-label="字体" value={l.font} onChange={(e) => change({ font: e.target.value })}>
                        {fonts.map((f) => (
                          <option key={f}>{f}</option>
                        ))}
                      </select>
                      {field("size", "字号", 1, 1600)}
                      <select
                        aria-label="文字对齐"
                        value={l.align}
                        onChange={(e) => change({ align: e.target.value as Layer["align"] })}
                      >
                        <option value="left">左对齐</option>
                        <option value="center">居中</option>
                        <option value="right">右对齐</option>
                      </select>
                      <button className={l.bold ? "active" : ""} onClick={() => change({ bold: !l.bold })}>
                        <b>加粗</b>
                      </button>
                    </>
                  )}
                  <select
                    aria-label="混合模式"
                    value={l.blend}
                    onChange={(e) => change({ blend: e.target.value as Layer["blend"] })}
                  >
                    {blends.map((b, i) => (
                      <option key={b} value={b}>
                        {["正常", "正片叠底", "滤色", "叠加", "变暗", "变亮", "差值"][i]}
                      </option>
                    ))}
                  </select>
                  {l.kind === "image" && l.src && (
                    <button className="wide" onClick={redraw}><ImageIcon />用 Codex 重绘此层</button>
                  )}
                  {l.kind !== "image" && (
                    <label>
                      填充
                      <input type="color" aria-label="图层颜色" value={l.fill} onChange={(e) => color(e.target.value)} />
                    </label>
                  )}
                </>
              ))}
          </fieldset>
        )}
      </div>
      <div
        className="is-row is-head"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => reorder(e.dataTransfer.getData("layer"), "")}
      >
        <strong>图层</strong>
        <small>{a.layers.length}</small>
        {imageCount > 0 && <button title="只看图片图层" aria-pressed={imagesOnly} className={imagesOnly ? "active" : ""}
          onClick={() => setImagesOnly(!imagesOnly)}><ImageIcon />图片 {imageCount}</button>}
        <span className="is-fill" />
        {l?.parent && <button onClick={() => reorder(l.id, "")}>移出组</button>}
        <button title="新建图层组" onClick={() => create("group")}>
          <FolderPlus />
        </button>
        <button title="新建图层" onClick={() => setAdd(!add)}>
          <Plus />
        </button>
      </div>
      {add && (
        <div className="is-row is-wrap">
          {(["image", "text", "rect", "ellipse", "group"] as Kind[]).map((k, i) => (
            <button key={k} onClick={() => create(k)}>
              {["像素层", "文字", "矩形", "椭圆", "组"][i]}
            </button>
          ))}
        </div>
      )}
      <div className="is-layerlist">
        {arranged(a).filter(({ l }) => !imagesOnly || !imageCount || (l.kind === "image" && l.src)).map(({ l: item, depth }) => (
          <div
            key={item.id}
            draggable={!blocked(a, item)}
            onDragStart={(e) => e.dataTransfer.setData("layer", item.id)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              reorder(e.dataTransfer.getData("layer"), item.id);
            }}
            className={"is-layer is-row " + (item === l ? "active" : "")}
            style={{ paddingLeft: 6 + depth * 12 }}
            onClick={() => {
              select(item.id);
              setAdjust(false);
              if (item.kind !== "image") setInk(item.fill);
            }}
          >
            <button
              title="切换可见性"
              onClick={(e) => {
                e.stopPropagation();
                edit(patchLayer(a, item.id, { visible: !item.visible }));
              }}
            >
              {item.visible ? <Eye /> : <EyeOff />}
            </button>
            <span
              className={"is-layericon" + (item.src ? " is-raster" : "")}
              style={{
                backgroundColor: item.kind === "rect" || item.kind === "ellipse" ? item.fill : undefined,
                borderRadius: item.kind === "ellipse" ? "50%" : 3,
              }}
            >
              {item.kind === "text" ? (
                <Type />
              ) : item.kind === "group" ? (
                <Folder />
              ) : item.kind === "image" ? (
                item.src ? (
                  <img src={item.src} alt="" />
                ) : (
                  <ImageIcon />
                )
              ) : null}
            </span>
            <span className="is-fill">{item.name}</span>
            <button
              title={item.locked ? "解锁图层" : "锁定图层"}
              onClick={(e) => {
                e.stopPropagation();
                edit(patchLayer(a, item.id, { locked: !item.locked }));
              }}
            >
              {item.locked ? <Lock /> : <Unlock />}
            </button>
          </div>
        ))}
        {!a.layers.length && <p>点击 ＋ 新建图层，或直接使用画笔。</p>}
      </div>
      <div className="is-row is-head">
        <button title="上移一层" disabled={locked} onClick={() => shift(1)}>
          <ArrowUp />
        </button>
        <button title="下移一层" disabled={locked} onClick={() => shift(-1)}>
          <ArrowDown />
        </button>
        <button title="复制图层" disabled={!l || blocked(a, l, false)} onClick={duplicate}>
          <Copy />
        </button>
        <span className="is-fill" />
        <button
          title="删除图层"
          disabled={locked}
          onClick={() => {
            if (!l) return;
            const ids = family(a, l.id);
            if (a.layers.some((i) => ids.has(i.id) && i.locked)) return notice("组内存在锁定层");
            edit({ ...a, layers: a.layers.filter((x) => !ids.has(x.id)) }, "");
          }}
        >
          <Trash2 />
        </button>
      </div>
    </div>
  );
}
