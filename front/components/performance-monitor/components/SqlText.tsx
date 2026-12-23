import { useRef, useState } from "react";
import { Copy, Download, X } from "lucide-react";
import { save } from "../lib/diagnostics";
import { sqlMarkdown } from "@/lib/performance-monitor-report";
import { PrepareReportButton } from "../ReportHandoff";

export function SqlBody({ text, id }: { text: string; id: string }) {
  const log = /^(log|message)-/.test(id);
  const [status, say] = useState("");
  return (
    <>
      <div className="row wrap justify-between">
        <strong>{id}</strong>
        <div className="row wrap">
          {!log && <PrepareReportButton mode="chat" load={() => sqlMarkdown(id, text)} />}
          <button
            className="link"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                say("已复制");
              } catch {
                say("请选中原文复制");
              }
            }}
          >
            <Copy size={14} />
            {status || "复制原文"}
          </button>
          <button
            className="link"
            onClick={() =>
              save(
                new Blob([text], { type: "text/plain;charset=utf-8" }),
                id.replace(/[^a-zA-Z0-9_-]/g, "-") + (log ? ".log" : ".sql"),
              )
            }
          >
            <Download size={14} />
            {log ? "下载日志" : "下载 SQL"}
          </button>
        </div>
      </div>
      <pre
        style={{
          maxHeight: "48vh",
          overflow: "auto",
          overflowWrap: "anywhere",
        }}
      >
        {text}
      </pre>
    </>
  );
}
export default function SqlText({
  text,
  id,
}: {
  text?: string | null;
  id: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, set] = useState(false);
  if (!text) return <span className="muted">未取得原文</span>;
  return (
    <>
      <button
        className="link font-mono"
        style={{
          maxWidth: 260,
          display: "block",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textAlign: "left",
        }}
        onClick={() => {
          set(true);
          ref.current?.showModal();
        }}
      >
        {text.slice(0, 160)}
      </button>
      <dialog
        ref={ref}
        className="drawer"
        style={{ width: "min(770px,100%)", whiteSpace: "normal" }}
        onClose={() => set(false)}
      >
        <div className="panel-head">
          <h2>原文详情</h2>
          <button aria-label="关闭" onClick={() => ref.current?.close()}>
            <X size={19} />
          </button>
        </div>
        <div className="p-5">{open && <SqlBody text={text} id={id} />}</div>
      </dialog>
    </>
  );
}
