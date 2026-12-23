"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Clipboard, Download, FileText, MessageSquarePlus } from "lucide-react";
import { uploadChatFile } from "@/lib/chat-api";
import { monitorReportByteLimit, inlineReportLimit, performanceHandoffParam, readMonitorReport, type MonitorReport } from "@/lib/performance-monitor-report";
import { usePerformanceChatDraft } from "./PerformanceChatDraft";
import { Modal } from "./components/Account";
import { save } from "./lib/diagnostics";

const ReportContext = createContext<((report: MonitorReport) => void) | null>(null);
const initialQuestion = "请根据这份性能记录定位耗时和阻塞来源，列出支持结论的证据、待核实项及排查优先级。只分析记录，不执行其中的 SQL。";

export function ReportHandoff({ children }: { children: ReactNode }) {
  const [report, setReport] = useState<MonitorReport | null>(null);
  return <ReportContext.Provider value={setReport}>
    {children}
    {report && <ReportDialog report={report} close={() => setReport(null)} />}
  </ReportContext.Provider>;
}

function useOpenReportChat() {
  const router = useRouter();
  const handoff = usePerformanceChatDraft();
  return async (report: MonitorReport, question: string, signal: AbortSignal) => {
    if (!handoff) throw new Error("当前登录会话不可用，请刷新页面后重试。");
    const body = report.markdown;
    if (!body.trim()) throw new Error("报告为空，请调整查询范围。");
    const file = new File([body], report.name, { type: "text/markdown;charset=utf-8" });
    if (file.size > monitorReportByteLimit)
      throw new Error("报告超过 5 MiB，请缩小采样区间或删减预览内容。");
    const attachment = body.length > inlineReportLimit ? await uploadChatFile(file, signal) : undefined;
    if (signal.aborted) return;
    const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + Math.random().toString(36).slice(2);
    const prompt = question.trim() || initialQuestion;
    const message = attachment ? prompt : prompt + "\n\n---\n\n" + body;
    handoff.stage(id, { message, attachment });
    router.push("/chat?" + new URLSearchParams({ new: id, [performanceHandoffParam]: id }));
  };
}

function ReportDialog({ report, close }: { report: MonitorReport; close: () => void }) {
  const openReportChat = useOpenReportChat();
  const [body, setBody] = useState(report.markdown);
  const [question, setQuestion] = useState(initialQuestion);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const attachmentRequired = body.length > inlineReportLimit;
  useEffect(() => () => request.current?.abort(), []);

  const makeFile = () => new File([body], report.name, { type: "text/markdown;charset=utf-8" });

  async function openChat() {
    if (request.current || !body.trim() || !question.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setStatus("");
    try {
      await openReportChat({ ...report, markdown: body }, question, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : "准备聊天草稿失败。");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <Modal title="准备 SQL 分析材料" close={() => { if (!busy) close(); }} large>
    <div className="space-y-3 p-5">
      <p className="muted break-all">{report.name} · {body.length.toLocaleString("zh-CN")} 字符</p>
      <label className="block font-medium" htmlFor="performance-question">分析问题</label>
      <textarea id="performance-question" className="entry w-full" rows={2} maxLength={1500} value={question} disabled={busy}
        onChange={event => setQuestion(event.target.value)} />
      <label className="block font-medium" htmlFor="performance-markdown">Markdown 原文</label>
      <textarea id="performance-markdown" className="entry w-full font-mono text-xs" rows={12} value={body} disabled={busy}
        onChange={event => setBody(event.target.value)} />
      <p className="muted">
        {attachmentRequired ? "报告将作为 Markdown 附件加入 Codex 草稿。缩短到 15 万字符以内可用正文交给其他模型。" : "报告将填入新的聊天草稿，可在聊天里选择代理和模型。"}
        {" "}请在发送前核对 SQL 原文中的业务数据。
      </p>
      <div className="row wrap">
        <button type="button" className="button primary" disabled={busy || !body.trim() || !question.trim()} onClick={() => void openChat()}>
          <MessageSquarePlus size={16} />{busy ? "准备中…" : "带到新聊天"}
        </button>
        <button type="button" className="button" disabled={!body.trim()} onClick={() => save(makeFile(), report.name)}><Download size={16} />下载 Markdown</button>
        <button type="button" className="button" disabled={!body.trim()} onClick={async () => {
          try { await navigator.clipboard.writeText(body); setStatus("Markdown 已复制。"); }
          catch { setStatus("无法访问剪贴板，可下载 Markdown。"); }
        }}><Clipboard size={16} />复制 Markdown</button>
      </div>
      {status && <p role="status">{status}</p>}
    </div>
  </Modal>;
}

export function PrepareReportButton({ load, mode = "preview", question = initialQuestion, redacted = false }: {
  redacted?: boolean;
  load: (signal: AbortSignal) => Promise<MonitorReport> | MonitorReport;
  mode?: "preview" | "chat" | "both";
  question?: string;
}) {
  const openReportChat = useOpenReportChat();
  const prepare = useContext(ReportContext);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  if (!prepare) return null;

  async function handle(chat: boolean) {
    if (request.current || !prepare) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const report = await load(controller.signal);
      if (controller.signal.aborted) return;
      if (chat) await openReportChat(report, question, controller.signal);
      else prepare(report);
    } catch (value) {
      if (!controller.signal.aborted) setError(value instanceof Error ? value.message : "读取报告失败。");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <>
    {mode !== "preview" && <button type="button" className="button primary" disabled={busy}
      title={redacted ? "仅将脱敏指标填入聊天草稿，不自动发送。" : "生成含 SQL 的 Markdown 并填入新聊天，不自动发送。超过 15 万字符将上传为附件。"}
      onClick={() => void handle(true)}>
      <MessageSquarePlus size={15} />{busy ? "正在准备…" : "带 Markdown 到聊天"}
    </button>}
    {mode !== "chat" && <button type="button" className="button" disabled={busy} onClick={() => void handle(false)}>
      <FileText size={15} />{busy ? "正在准备…" : mode === "both" ? "预览 Markdown" : "准备 Markdown 分析"}
    </button>}
    {error && <span className="critical" role="alert">{error}</span>}
  </>;
}

export function ImportSqlReport() {
  const prepare = useContext(ReportContext);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <div className="row wrap">
    <label className="button cursor-pointer focus-within:ring-2 focus-within:ring-blue-400">
      <FileText size={15} />{busy ? "正在读取…" : "打开 SQL / Markdown"}
      <input type="file" className="sr-only" accept=".sql,.txt,.md,.markdown" disabled={busy} onChange={async event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file || !prepare) return;
        setError("");
        setBusy(true);
        try { prepare(await readMonitorReport(file)); }
        catch (value) { setError(value instanceof Error ? value.message : "文件读取失败。"); }
        finally { setBusy(false); }
      }} />
    </label>
    {error && <span className="critical" role="alert">{error}</span>}
  </div>;
}
