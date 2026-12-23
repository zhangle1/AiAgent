import {
  arranged,
  blank,
  blocked,
  checkSize,
  decode,
  layer,
  short,
  type Artwork,
  type Layer,
  type Point,
  visible,
} from "./document";
const cache = new Map<string, HTMLImageElement>();
export function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
export async function decodeImage(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  checkSize(image.naturalWidth, image.naturalHeight);
  return image;
}
export function retainImage(image: HTMLImageElement) {
  cache.set(image.src, image);
}
export async function ready(a: Artwork) {
  for (const l of a.layers) {
    if (l.src && !cache.has(l.src)) retainImage(await decodeImage(l.src));
  }
  return a;
}
export function release(arts: Artwork[]) {
  const keep = new Set(arts.flatMap((a) => a.layers.map((l) => l.src)));
  for (const key of cache.keys()) if (!keep.has(key)) cache.delete(key);
}
export function drawLayer(ctx: CanvasRenderingContext2D, l: Layer) {
  ctx.save();
  ctx.translate(l.x + l.w / 2, l.y + l.h / 2);
  ctx.rotate((l.angle * Math.PI) / 180);
  ctx.translate(-l.w / 2, -l.h / 2);
  ctx.globalAlpha = l.opacity / 100;
  ctx.globalCompositeOperation = l.blend;
  if (l.brightness !== 100 || l.contrast !== 100 || l.saturation !== 100 || l.blur)
    ctx.filter =
      "brightness(" +
      l.brightness +
      "%) contrast(" +
      l.contrast +
      "%) saturate(" +
      l.saturation +
      "%) blur(" +
      l.blur +
      "px)";
  ctx.fillStyle = l.fill;
  if (l.kind === "rect") ctx.fillRect(0, 0, l.w, l.h);
  if (l.kind === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(l.w / 2, l.h / 2, l.w / 2, l.h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (l.kind === "text") {
    ctx.font = (l.bold ? "bold " : "") + l.size + 'px "' + l.font + '", sans-serif';
    ctx.textBaseline = "top";
    ctx.textAlign = l.align;
    const alignX = l.align === "left" ? 0 : l.align === "center" ? l.w / 2 : l.w;
    ctx.beginPath();
    ctx.rect(0, 0, l.w, l.h);
    ctx.clip();
    l.text.split("\n").forEach((row, i) => ctx.fillText(row, alignX, i * l.size * 1.22, l.w));
  }
  if (l.kind === "image" && l.src) {
    const img = cache.get(l.src);
    if (img) ctx.drawImage(img, 0, 0, l.w, l.h);
  }
  ctx.restore();
}
export function paint(c: HTMLCanvasElement, a: Artwork, white = false, live?: { id: string; canvas: HTMLCanvasElement }) {
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, c.width, c.height);
  if (white) {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.save();
  ctx.scale(c.width / a.width, c.height / a.height);
  for (const { l } of arranged(a).reverse())
    if (visible(a, l) && l.kind !== "group") {
      if (l.id === live?.id) {
        ctx.save();
        ctx.globalAlpha = l.opacity / 100;
        ctx.globalCompositeOperation = l.blend;
        ctx.drawImage(live.canvas, 0, 0);
        ctx.restore();
      } else drawLayer(ctx, l);
    }
  ctx.restore();
}
export function render(a: Artwork, white = false) {
  const c = canvas(a.width, a.height);
  paint(c, a, white);
  return c;
}
export function hit(a: Artwork, p: Point) {
  return arranged(a)
    .map((item) => item.l)
    .find((l) => {
      if (l.kind === "group" || blocked(a, l) || !visible(a, l)) return false;
      const t = (-l.angle * Math.PI) / 180,
        dx = p.x - l.x - l.w / 2,
        dy = p.y - l.y - l.h / 2;
      const x = (dx * Math.cos(t) - dy * Math.sin(t)) / (l.w / 2),
        y = (dx * Math.sin(t) + dy * Math.cos(t)) / (l.h / 2);
      if (Math.abs(x) > 1 || Math.abs(y) > 1 || (l.kind === "ellipse" && x * x + y * y > 1)) return false;
      if (l.kind === "image") {
        const img = cache.get(l.src);
        if (!img) return false;
        const ctx = canvas(1, 1).getContext("2d")!;
        ctx.drawImage(img, ((x + 1) * img.width) / 2, ((y + 1) * img.height) / 2, 1, 1, 0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3] > 5;
      }
      return true;
    });
}
export async function loadFile(f: File): Promise<Artwork> {
  if (f.size > 48000000) throw Error("文件不能超过 48 MB");
  if (/\.kbdesign\.json$/i.test(f.name)) return ready(decode(await f.text()));
  if (/\.psd$/i.test(f.name)) {
    const { readPsd } = await import("ag-psd");
    const buf = await f.arrayBuffer(),
      header = new DataView(buf);
    checkSize(header.getUint32(18), header.getUint32(14));
    if (header.getUint16(22) !== 8 || header.getUint16(24) !== 3) throw Error("请先转换为 RGB 8 位 PSD");
    const psd = readPsd(buf, { skipThumbnail: true });
    const a = blank(psd.width, psd.height, "");
    function walk(group: typeof psd.children, parent = "") {
      for (const x of group || []) {
        const l = layer(x.children ? "group" : "image", {
          name: x.name || "图层",
          visible: !x.hidden,
          parent,
          opacity: Math.round((x.opacity ?? 1) * 100),
        });
        if (x.children) {
          a.layers.push(l);
          walk(x.children, l.id);
        } else if (x.canvas?.width && x.canvas.height)
          a.layers.push({
            ...l,
            x: x.left || 0,
            y: x.top || 0,
            w: x.canvas.width,
            h: x.canvas.height,
            src: x.canvas.toDataURL(),
          });
      }
    }
    walk(psd.children);
    if (!a.layers.length && psd.canvas)
      a.layers.push(layer("image", { src: psd.canvas.toDataURL(), w: a.width, h: a.height }));
    return ready(decode(JSON.stringify(a)));
  }
  if (!/\.(png|jpe?g|webp)$/i.test(f.name)) throw Error("请选择 PNG、JPEG、WebP、PSD 或 .kbdesign.json");
  const uri = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = uri;
    await img.decode();
    checkSize(img.width, img.height);
    const c = canvas(img.width, img.height);
    c.getContext("2d")!.drawImage(img, 0, 0);
    const a = blank(img.width, img.height, "");
    a.layers.push(layer("image", { name: short(f.name), src: c.toDataURL(), w: img.width, h: img.height }));
    return ready(a);
  } finally {
    URL.revokeObjectURL(uri);
  }
}
export function toBlob(c: HTMLCanvasElement, type = "image/png") {
  return new Promise<Blob>((resolve, reject) =>
    c.toBlob((blob) => (blob?.type === type ? resolve(blob) : reject(Error("浏览器不支持该导出格式"))), type, 0.95),
  );
}
function xml(s: string) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function svg(a: Artwork) {
  const out = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      a.width +
      '" height="' +
      a.height +
      '" viewBox="0 0 ' +
      a.width +
      " " +
      a.height +
      '">',
  ];
  for (const { l } of arranged(a).reverse()) {
    if (!visible(a, l) || l.kind === "group") continue;
    out.push(
      '<g opacity="' +
        l.opacity / 100 +
        '" transform="translate(' +
        l.x +
        " " +
        l.y +
        ") rotate(" +
        l.angle +
        " " +
        l.w / 2 +
        " " +
        l.h / 2 +
        ')" fill="' +
        l.fill +
        '" style="mix-blend-mode:' +
        (l.blend === "source-over" ? "normal" : l.blend) +
        ";filter:brightness(" +
        l.brightness +
        "%) contrast(" +
        l.contrast +
        "%) saturate(" +
        l.saturation +
        "%) blur(" +
        l.blur +
        'px)">',
    );
    if (l.kind === "ellipse")
      out.push('<ellipse cx="' + l.w / 2 + '" cy="' + l.h / 2 + '" rx="' + l.w / 2 + '" ry="' + l.h / 2 + '"/>');
    if (l.kind === "image" || l.kind === "rect")
      out.push(
        "<" +
          (l.kind === "image" ? 'image preserveAspectRatio="none" href="' + l.src + '"' : "rect") +
          ' width="' +
          l.w +
          '" height="' +
          l.h +
          '"/>',
      );
    if (l.kind === "text")
      l.text
        .split("\n")
        .forEach((line, i) =>
          out.push(
            '<text dominant-baseline="text-before-edge" text-anchor="' +
              { left: "start", center: "middle", right: "end" }[l.align] +
              '" x="' +
              (l.align === "center" ? l.w / 2 : l.align === "right" ? l.w : 0) +
              '" y="' +
              i * l.size * 1.22 +
              '" font-size="' +
              l.size +
              '" font-weight="' +
              (l.bold ? 700 : 400) +
              '" font-family="' +
              xml(l.font) +
              '">' +
              xml(line) +
              "</text>",
          ),
        );
    out.push("</g>");
  }
  return new Blob([...out, "</svg>"], { type: "image/svg+xml" });
}
export async function exportArt(a: Artwork, format: string) {
  await ready(a);
  if (format === "kbdesign.json") return new Blob([JSON.stringify(a, null, 2)], { type: "application/json" });
  if (format === "svg") return svg(a);
  if (format === "psd") {
    const { writePsd } = await import("ag-psd");
    const list = arranged(a)
      .reverse()
      .filter(({ l }) => l.kind !== "group" && visible(a, l));
    if (!list.length || list.length * a.width * a.height > 64000000)
      throw Error("请保留可见图层，并控制 PSD 总图层像素在 6400 万以内");
    const children = list.map(({ l }) => ({
      name: l.name,
      canvas: render({ ...a, layers: [{ ...l, parent: "", blend: "source-over" }] }),
      blendMode: l.blend === "source-over" ? ("normal" as const) : l.blend,
    }));
    return new Blob([writePsd({ width: a.width, height: a.height, canvas: render(a), children }, { trimImageData: true })], {
      type: "image/vnd.adobe.photoshop",
    });
  }
  return toBlob(render(a, format === "jpeg"), "image/" + format);
}
export async function downloadArt(a: Artwork, name: string, format: string) {
  const blob = await exportArt(a, format),
    el = document.createElement("a");
  el.href = URL.createObjectURL(blob);
  el.download = name + "." + format;
  el.click();
  setTimeout(() => URL.revokeObjectURL(el.href), 60000);
}
