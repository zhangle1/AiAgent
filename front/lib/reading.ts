import type { ReadingAction } from "./reading-types";

export const maxShots = 10;
export const sessionBook = (session?: string | null) => /^read-([a-f0-9]{32})-[a-f0-9]{24}$/i.exec(session ?? "")?.[1]?.toLowerCase();

export function newReadingSession(book: string) {
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(12)), value => value.toString(16).padStart(2, "0")).join("");
  return "read-" + book + "-" + suffix;
}

export function captureRange(from: number, to: number, pages: number, count: number) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || from > to || to > pages)
    throw new Error("请输入有效的起止页码，范围为 1–" + pages + "。");
  const amount = to - from + 1;
  if (count + amount > maxShots) throw new Error(`含首尾共 ${amount} 页，本轮还可添加 ${maxShots - count} 张。请分批截取。`);
  return Array.from({ length: amount }, (_, index) => from + index);
}

// A successful reply to whole pages can suggest the next page. A question or a figure crop does not advance it.
export function nextReadingPage(messages: { role: string; status?: string; content: string; attachments?: { file_name: string }[] }[]) {
  for (let i = messages.length - 1; i > 0; i--) {
    const answer = messages[i], question = messages[i-1];
    if (answer.role !== "assistant" || answer.status !== "done" || !answer.content.trim() || question.role !== "user") continue;
    const files = question.attachments;
    if (!files?.length || !question.content.startsWith("【整理讲解】") || !files.every(file => /^第\d+页\.jpg$/.test(file.file_name))) continue;
    return Number(files[files.length - 1].file_name.match(/\d+/)?.[0]) + 1;
  }
}

// Only PDF captures carry page numbers. Local file names stay out of the prompt.
export const shotLabel = (name: string) => /^第\d+页(选区)?\.jpg$/.test(name) ? name.slice(0, -4) : "外部截图";
export const explanationStyles = ["重点精读", "逐页举例", "按章节举例", "简明讲解"] as const;
export type ExplanationStyle = typeof explanationStyles[number];

export function readingPrompt(title: string, files: string[], action: ReadingAction, question: string, style: ExplanationStyle, page: number) {
  if (action === "chat") return ["【普通聊天】", question.trim()].filter(Boolean).join("\n\n");
  if (action === "explain" && style === "重点精读") {
    const focus = files.length ? files.map((name, i) => "图" + (i+1) + " " + shotLabel(name)).join("、") : "当前第" + page + "页";
    return ["【整理讲解】【重点精读】" + focus + " · 《" + title + "》", question.trim()].filter(Boolean).join("\n\n");
  }
  const label = { implement: "修改代码", example: "代码示例", explain: "整理讲解" }[action];
  const source = files.length ? " · " + files.map((name, i) => "图" + (i+1) + " " + shotLabel(name)).join("、") : "";
  const mode = action === "explain" ? "【" + style + "】" : "";
  return ["【" + label + "】" + mode + "《" + title + "》" + source, question.trim()].filter(Boolean).join("\n\n");
}
