import { asBase64, generateImage, planImages, type ImagePart, type DesignImageRequest } from "@/lib/image-studio-api";
import { blank, blocked, layer, maxLayers, patchLayer, validate, type ImageReport, type Artwork, type Layer, type Proposal, type Sheet } from "./document";
import { canvas, decodeImage, retainImage } from "./render";

export type Size = DesignImageRequest["size"];
export type Mode = "auto" | "layers" | "single" | "cutout";
export type Picture = { name: string; image: HTMLImageElement; background: boolean; box?: ImagePart };
export const defaultPrompt = "根据参考图的风格、构图、色彩和光线，重新制作高精度商业视觉素材。";
export type ImageProgress = {
  stage: "plan" | "render" | "check" | "compose" | "edit";
  report?: ImageReport;
  index: number;
  thumbnails: string[];
};
export type ImageOptions = {
  project: number; prompt: string; mode: Mode; size: Size; reference?: HTMLImageElement;
  signal: AbortSignal; progress: (event: ImageProgress) => void; sheet: Sheet;
  chat?: boolean; planningPrompt?: string; codexModelId?: string; separateText?: boolean; extraLayers?: number; includeContext?: boolean;
};
export function aspect(w: number, h: number): Size {
  return w / h > 1.2 ? "1536x1024" : h / w > 1.2 ? "1024x1536" : "1024x1024";
}

export function compose(art: Artwork, pictures: Picture[]) {
  const layers = pictures.map(({ name, image, background, box }) => {
    const left = box ? art.width * box.x / 100 : 0;
    const top = box ? art.height * box.y / 100 : 0;
    const width = box ? art.width * box.w / 100 : art.width;
    const height = box ? art.height * box.h / 100 : art.height;
    const scale = (background ? Math.max : Math.min)(width / image.width, height / image.height);
    const w = Math.max(1, Math.round(image.width * scale)), h = Math.max(1, Math.round(image.height * scale));
    return layer("image", { name, src: image.src, w, h, x: Math.round(left + (width - w) / 2), y: Math.round(top + (height - h) / 2) });
  });
  // A generated scene belongs under existing typography. A single asset goes on top.
  const index = pictures[0]?.background
    ? art.layers.reduce((at, l, i) => l.kind === "image" || (l.kind === "rect" && l.locked) ? i + 1 : at, 0)
    : art.layers.length;
  return { ...art, layers: [...art.layers.slice(0, index), ...layers, ...art.layers.slice(index)] };
}

export async function readReference(source: File | string) {
  if (typeof source !== "string" && (!/^image\/(png|jpeg|webp)$/.test(source.type) || source.size > 8388608))
    throw Error("请选择 8 MiB 以内的 PNG、JPEG 或 WebP。");
  const src = typeof source === "string" ? source : "data:" + source.type + ";base64," + await asBase64(source);
  if (src.length > 11184850) throw Error("参考图超过 8 MiB。");
  return decodeImage(src);
}

export async function* makePictures(options: ImageOptions): AsyncGenerator<Picture> {
  const { project, prompt, mode, size, reference, signal, progress, sheet, chat, codexModelId, separateText } = options;
  if ((options.planningPrompt || prompt).length > 4000) throw Error("生图要求过长，请缩短描述。");
  const source = reference ? "已读取参考图 " + reference.width + " × " + reference.height : "从文字描述构图";
  const request: DesignImageRequest = { provider: "codex", codexModelId, prompt, size, reference: reference?.src, transparent: false };
  const thumbnails: string[] = [];
  let jobs: ImagePart[], summary = "", style = "";
  const planned = mode === "layers" || mode === "auto";
  if (planned) {
    progress({ stage: "plan", index: 0, thumbnails });
    const { width, height, layers } = sheet.art;
    const context = options.includeContext === false ? "" : layers.map(l =>
      (l.id === sheet.selected ? "当前选中 " : "") + l.kind + " " + l.name + (l.locked ? " 已锁定" : "")).join("、").slice(0, 8000);
    const plan = await planImages(project, { ...request, prompt: options.planningPrompt || prompt }, {
      mode, available: Math.max(0, maxLayers - layers.length - (options.extraLayers || 0)),
      canvas: width + "×" + height + "，已有图层 " + context, separateText: !!separateText,
    }, signal);
    signal.throwIfAborted();
    if (plan.intent === "edit") {
      progress({ stage: "edit", index: 0, thumbnails, report: { source, summary: plan.summary, style: "", layers: [] } });
      return;
    }
    jobs = plan.layers;
    summary = plan.summary;
    style = plan.style;
  } else {
    jobs = [{ name: mode === "cutout" ? "透明素材" : "生成图片", purpose: prompt.slice(0, 120), prompt,
      transparent: mode === "cutout", x: 0, y: 0, w: 100, h: 100 }];
  }
  const report = { source, summary, style, layers: jobs.map(({ name, purpose, transparent, x, y, w, h }) => ({
    name, purpose, transparent, location: planned ? "左 " + x + "% · 上 " + y + "% · 宽 " + w + "% · 高 " + h + "%" : undefined,
  })) };
  const seen = new Set<string>();
  const ratio = sheet.art.width / sheet.art.height;
  for (const [index, job] of jobs.entries()) {
    signal.throwIfAborted();
    const { name, transparent } = job;
    progress({ stage: "render", index, report, thumbnails: [...thumbnails] });
    const detail = planned ? [
      "只生成独立素材「" + name + "」。" + job.prompt,
      "共同画风：" + style,
      transparent ? "透明背景，主体完整居中并紧凑占据画幅。去掉环境和其他物体，工作台负责定位。" : "铺满画面，去除计划中另行制作的物体。",
      separateText ? "不要绘制文字。" : "",
    ].join("\n") : prompt;
    const src = await generateImage(project, { ...request, prompt: detail, transparent,
      size: planned && transparent ? aspect(ratio * job.w, job.h) : size }, signal);
    signal.throwIfAborted();
    progress({ stage: "check", index, report, thumbnails: [...thumbnails] });
    const image = await decodeImage(src);
    signal.throwIfAborted();
    if (seen.has(src)) throw Error("模型返回了重复图片，请调整提示词。");
    seen.add(src);
    const ctx = canvas(64, 64).getContext("2d")!;
    ctx.drawImage(image, 0, 0, 64, 64);
    const rgba = ctx.getImageData(0, 0, 64, 64).data;
    if (!rgba.some((v, k) => k % 4 === 3 && v > 8)) throw Error(name + "是空白图片，请调整提示词。");
    if (transparent && !rgba.some((v, k) => k % 4 === 3 && v < 128))
      throw Error(name + "缺少透明背景，请让 Codex 重试透明素材。");
    thumbnails.push(src);
    yield { name: name + " · AI", image, background: !transparent && (planned || !!chat), box: planned ? job : undefined };
  }
  progress({ stage: "compose", index: jobs.length, report, thumbnails });
}

export function checkComposition(next: Artwork, pictures: Picture[]) {
  validate(next);
  if (new Blob([JSON.stringify(next, null, 2)]).size > 48000000) throw Error("工程将超过 48 MB，请新建设计或减少素材。");
  pictures.forEach(p => retainImage(p.image));
}

// Only extract explicit, quoted copy. Descriptions of existing artwork stay with the image request.
export function splitDesignCopy(prompt: string) {
  const copy: { name: string; text: string }[] = [];
  const visual = prompt.replace(/(^|[，,。；;\s])(?:添加|新增|加入|设置)?(?:可编辑的?)?(副标题|主标题|标题)(?:文字)?\s*(?:为|是|写成|用|[:：])?\s*[「“"]([^」”"\n]{1,80})[」”"]/g,
    (_, prefix: string, name: string, value: string) => {
      if (!value.trim() || copy.length >= 2 || copy.some(x => x.name === name)) return _;
      copy.push({ name, text: value.trim() });
      return prefix;
    });
  return { copy, visual: copy.length ? visual + "。顶部留出约四分之一高度的干净浅色留白供后续排版，图片本身不要绘制文字。" : prompt };
}

export function hasTransparency(image: HTMLImageElement) {
  const ctx = canvas(64, 64).getContext("2d")!;
  ctx.drawImage(image, 0, 0, 64, 64);
  return ctx.getImageData(0, 0, 64, 64).data.some((v, k) => k % 4 === 3 && v < 128);
}

export function redrawProposal(sheet: Sheet, target: Layer, picture: Picture, prompt: string): Proposal {
  const current = sheet.art.layers.find(l => l.id === target.id);
  if (!current || current.kind !== "image" || current.src !== target.src || blocked(sheet.art, current))
    throw Error("目标图层已被删除、替换或锁定，已保留当前稿。");
  const next = patchLayer(sheet.art, current.id, { src: picture.image.src });
  checkComposition(next, [picture]);
  return {
    sheet: sheet.id, revision: sheet.revision, art: next, selected: current.id, done: true, count: 1,
    imagePrompt: prompt, base: sheet.art,
  };
}

export function imageProposal(sheet: Sheet, pictures: Picture[], prompt: string, copy: ReturnType<typeof splitDesignCopy>["copy"] = []): Proposal {
  const art = sheet.art;
  const empty = art.layers.length === 0 || (art.layers.length === 1 && art.layers[0].kind === "rect" &&
    art.layers[0].locked && art.layers[0].name === "背景" && art.layers[0].fill === "#ffffff");
  const first = pictures[0].image;
  // Only adapt an untouched default canvas. Never resize an existing design.
  const resize = empty && sheet.revision === 0 && art.width === 1920 && art.height === 1080;
  const base = resize ? blank(first.width, first.height, "") : art;
  const next = compose(base, pictures);
  let y = Math.round(next.height * 0.065);
  for (const { name, text } of [...copy].sort((a, b) => Number(a.name === "副标题") - Number(b.name === "副标题"))) {
    const size = Math.max(1, Math.round(Math.min(next.height * 0.09, next.width * (name === "副标题" ? 0.046 : 0.085), next.width * 0.9 / text.length)));
    const h = Math.ceil(size * 1.32);
    next.layers.push(layer("text", { name: name + " · " + text, text, size, bold: name !== "副标题", align: "center",
      fill: "#093779", x: Math.round(next.width * 0.05), y, w: Math.max(1, Math.round(next.width * 0.9)), h }));
    y += h + Math.round(size * 0.12);
  }
  checkComposition(next, pictures);
  const selected = next.layers.find(l => l.src === (pictures.find(p => !p.background) || pictures[0]).image.src && !base.layers.some(old => old.id === l.id))?.id || "";
  return {
    sheet: sheet.id, revision: sheet.revision, art: next, selected: copy.length ? next.layers.at(-1)!.id : selected, done: true, count: pictures.length + copy.length,
    imagePrompt: prompt, base: resize ? undefined : art,
  };
}
