import { useState } from "react";
import { Sparkles, Copy, Download, Send } from "lucide-react";
import { Report, evidenceMarkdown, save } from "../../lib/diagnostics";
import { PrepareReportButton } from "../../ReportHandoff";
import { api } from "@/lib/performance-monitor-api";
export default function Assistant({
  report,
  enabled,
  question,
  setQuestion,
}: {
  report: Report;
  enabled: boolean;
  question: string;
  setQuestion: (value: string) => void;
}) {
  const [messages, add] = useState<{ question: string; answer: string }[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const body =
    report.brief +
    "\n" +
    messages.map((m) => "提问　" + m.question + "\n" + m.answer).join("\n\n") +
    "\n" +
    question;
  return (
    <section className="panel copilot">
      <div className="panel-head">
        <div className="row">
          <span className="metric-icon purple">
            <Sparkles size={17} />
          </span>
          <h2>AI 协同诊断</h2>
        </div>
        <span className={"tag " + (enabled ? "green" : "gray")}>
          {enabled ? "模型已配置" : "聊天草稿"}
        </span>
      </div>
      <div className="px-5 pb-5 space-y-4">
        <p className="muted">
          {enabled
            ? "带到新聊天的报告含 SQL，核对后再发送。「发送问题」仅向诊断模型提交问题和统计摘要。"
            : "可将问题和含 SQL 的排查报告带到新聊天，核对后再发送。复制和下载仅含统计摘要与问答。"}
        </p>
        <details>
          <summary>查看脱敏统计摘要</summary>
          <pre>{report.brief}</pre>
        </details>
        {messages.map((item, i) => (
          <div key={i}>
            <b>{item.question}</b>
            <p className="whitespace-pre-wrap mt-2">{item.answer}</p>
          </div>
        ))}
        <textarea
          className="entry"
          value={question}
          maxLength={1500}
          onChange={(e) => setQuestion(e.target.value)}
          aria-label="诊断问题"
          rows={4}
        />
        <div className="row wrap">
          <PrepareReportButton mode="chat" question={question}
            load={signal => evidenceMarkdown(report.result.filter, signal)} />
          {enabled && (
            <button
              className="button primary"
              disabled={busy || !question.trim()}
              onClick={async () => {
                setBusy(true);
                setStatus("");
                try {
                  const reply = await api<{ answer: string }>(
                    "diagnostics/ask",
                    "POST",
                    { question, filter: report.result.filter },
                  );
                  add([...messages, { question, answer: reply.answer }]);
                  setQuestion("");
                } catch (e) {
                  setStatus((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Send size={14} />
              {busy ? "分析中…" : "发送问题"}
            </button>
          )}
          <button
            className="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(body);
                setStatus("诊断材料已复制");
              } catch {
                setStatus("无法复制，请下载 Markdown");
              }
            }}
          >
            <Copy size={14} />
            复制材料
          </button>
          <button
            className="button"
            onClick={() =>
              save(new Blob([body], { type: "text/markdown" }), "诊断协作.md")
            }
          >
            <Download size={14} />
            Markdown
          </button>
        </div>
        <p className="muted" role="status">
          {status}
        </p>
      </div>
    </section>
  );
}
