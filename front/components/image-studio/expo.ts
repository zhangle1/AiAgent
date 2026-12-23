import { expoImage } from "@/lib/image-studio-api";
import { blank, layer, validate } from "./document";
import { ready } from "./render";

// Preserve original pixels at their native resolution. Placement is stored separately.
export async function expoArtwork(signal: AbortSignal) {
  const art = blank(1080, 1920, "");
  const assets = [
    ["sky", "背景 · 云海与群山", 0, 0, 1080, 1920],
    ["ribbon", "飘带 · 数字织锦", -65, 444, 1210, 1400],
    ["island", "主体 · 智算浮岛", 18, 516, 1044, 1304],
    ["air", "前景 · 飞机", 745, 1418, 307, 154],
    ["title", "标题 · 智算夯基 时代之擎", 141, 202, 802, 297],
    ["logos", "标识 · 中国电信与天翼 AI", 29, -83, 1022, 341],
  ] as const;
  art.layers = await Promise.all(assets.map(async ([key, name, x, y, w, h]) =>
    layer("image", { name, x, y, w, h, src: await expoImage(key, signal) })));
  const white = "#ffffff";
  function info(text: string, x: number, y: number, w: number, size: number, bold = false) {
    return layer("text", { name: text, text, x, y, w, h: Math.ceil(size * 1.35), size, bold, fill: white, align: "center" });
  }
  art.layers.push(
    layer("rect", { name: "展讯底色", x: 0, y: 1625, w: 1080, h: 214, fill: "#00458d", opacity: 70 }),
    layer("rect", { name: "分隔线", x: 495, y: 1678, w: 2, h: 108, fill: white, opacity: 64 }),
    info("17–21", 141, 1657, 323, 72, true),
    info("2026.9", 141, 1742, 323, 46),
    info("B1展厅B1C008", 536, 1680, 430, 46, true),
    info("南宁国际会展中心", 536, 1744, 430, 39),
    layer("rect", { name: "展会底色", x: 0, y: 1839, w: 1080, h: 81, fill: "#087fc9" }),
    info("第23届中国-东盟博览会人工智能展", 65, 1861, 950, 34, true),
  );
  return ready(validate(art));
}
