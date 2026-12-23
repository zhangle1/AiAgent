export type MonitorReport = { name: string; markdown: string };

export const inlineReportLimit = 150_000;
export const monitorReportByteLimit = 5 * 1024 * 1024;
export const performanceHandoffParam = "performance_report";

function reportBasename(name: string) {
  return name.replace(/\.(sql|txt|md|markdown)$/i, "").replace(/[^\p{L}\p{N}_. -]+/gu, "-").slice(0, 90) || "SQL";
}

export function sqlMarkdown(name: string, sql: string): MonitorReport {
  const title = reportBasename(name);
  const commands = sql.replace(/\r\n?/g, "\n").split("\n").map(line => "    " + line).join("\n");
  return { name: title + ".md", markdown: "# " + title + "\n\n## SQL 原文\n\n" + commands + "\n" };
}

export async function readMonitorReport(file: File): Promise<MonitorReport> {
  if (file.size > monitorReportByteLimit) throw new Error("文件超过 5 MiB，请先缩小范围。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error("无法读取文件，请使用 UTF-8 或带 BOM 的 UTF-16。");
  }
  if (!text.trim() || text.includes("\0")) throw new Error("请选择含文本内容的 SQL 或 Markdown 文件。");
  return /\.(md|markdown)$/i.test(file.name)
    ? { name: reportBasename(file.name) + ".md", markdown: text }
    : sqlMarkdown(file.name, text);
}
