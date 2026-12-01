export const drawingWidth = 1200;
export const drawingHeight = 750;

export type Point = { x: number; y: number };
export type ShapeKind = "rectangle" | "diamond" | "ellipse" | "arrow" | "line" | "pen" | "text";
export type Shape = { kind: ShapeKind; color: string; points: Point[]; text?: string };
type Bounds = { left: number; top: number; right: number; bottom: number };

const font = '26px system-ui, "Microsoft YaHei", sans-serif';

export function shapeBounds(context: CanvasRenderingContext2D, shape: Shape): Bounds {
  const [first] = shape.points;
  if (shape.kind === "text") {
    context.font = font;
    const width = context.measureText(shape.text ?? "").width;
    return { left: first.x, top: first.y - 18, right: first.x + width, bottom: first.y + 18 };
  }
  return shape.points.reduce((bounds, { x, y }) => ({
    left: Math.min(bounds.left, x), top: Math.min(bounds.top, y),
    right: Math.max(bounds.right, x), bottom: Math.max(bounds.bottom, y),
  }), { left: first.x, top: first.y, right: first.x, bottom: first.y });
}

export function drawShape(context: CanvasRenderingContext2D, shape: Shape) {
  const [start, end = start] = shape.points;
  const { left, top, right, bottom } = shapeBounds(context, shape);
  const width = right - left;
  const height = bottom - top;
  const middleX = (left + right) / 2;
  const middleY = (top + bottom) / 2;
  context.lineWidth = 3;
  context.strokeStyle = shape.color;
  context.fillStyle = shape.color;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  switch (shape.kind) {
    case "text":
      context.font = font;
      context.textBaseline = "middle";
      context.fillText(shape.text ?? "", start.x, start.y);
      return;
    case "rectangle":
      context.rect(left, top, width, height);
      break;
    case "ellipse":
      context.ellipse(middleX, middleY, width / 2, height / 2, 0, 0, Math.PI * 2);
      break;
    case "diamond":
      context.moveTo(middleX, top);
      context.lineTo(right, middleY);
      context.lineTo(middleX, bottom);
      context.lineTo(left, middleY);
      context.closePath();
      break;
    case "pen":
      if (shape.points.length === 1) {
        context.arc(start.x, start.y, 1.5, 0, Math.PI * 2);
        context.fill();
        return;
      }
      context.moveTo(start.x, start.y);
      for (const point of shape.points.slice(1)) context.lineTo(point.x, point.y);
      break;
    case "arrow":
    case "line":
      context.moveTo(start.x, start.y);
      context.lineTo(end.x, end.y);
      if (shape.kind === "arrow") {
        const angle = Math.atan2(end.y - start.y, end.x - start.x);
        const length = Math.min(16, Math.hypot(end.x - start.x, end.y - start.y) * 0.55);
        for (const direction of [angle - Math.PI / 6, angle + Math.PI / 6]) {
          context.moveTo(end.x, end.y);
          context.lineTo(end.x - length * Math.cos(direction), end.y - length * Math.sin(direction));
        }
      }
      break;
  }
  context.stroke();
}

export function hitShape(context: CanvasRenderingContext2D, shape: Shape, point: Point) {
  const { left, top, right, bottom } = shapeBounds(context, shape);
  const tolerance = 10;
  if (point.x < left - tolerance || point.x > right + tolerance || point.y < top - tolerance || point.y > bottom + tolerance) return false;
  if (shape.kind !== "arrow" && shape.kind !== "line" && shape.kind !== "pen") return true;
  return shape.points.some((end, index) => {
    const start = shape.points[Math.max(0, index - 1)];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
    return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy) <= tolerance;
  });
}

export async function exportDrawing(shapes: Shape[]): Promise<File> {
  if (!shapes.length) throw new Error("请先绘制内容。");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前浏览器无法导出画布。");
  const bounds = shapes.map((shape) => shapeBounds(context, shape));
  const padding = 28;
  const left = Math.min(...bounds.map((item) => item.left)) - padding;
  const top = Math.min(...bounds.map((item) => item.top)) - padding;
  const width = Math.max(...bounds.map((item) => item.right)) - left + padding;
  const height = Math.max(...bounds.map((item) => item.bottom)) - top + padding;
  const scale = Math.min(2, 1800 / width, 1200 / height);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setTransform(scale, 0, 0, scale, -left * scale, -top * scale);
  shapes.forEach((shape) => drawShape(context, shape));
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("图片导出失败，请重试。");
  const time = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium" }).format(new Date()).replaceAll(":", "-");
  return new File([blob], `绘图-${time.replace(" ", "_")}.png`, { type: "image/png" });
}
