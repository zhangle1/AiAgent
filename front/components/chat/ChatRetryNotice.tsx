"use client";

import { useEffect, useState } from "react";
import { CircleAlert, RefreshCw, X } from "lucide-react";
import { getChatRetryAction, type ChatStreamRecord } from "./ChatStreamProvider";

export function ChatRetryNotice({ stream, onRetry, onCancel }: {
  stream: ChatStreamRecord;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (stream.retryAt === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [stream.retryAt]);
  const seconds = Math.max(0, Math.ceil(((stream.retryAt ?? now) - now) / 1000));
  const action = getChatRetryAction(stream);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
      <CircleAlert size={17} className="shrink-0" aria-hidden="true" />
      <p role="alert" className="min-w-0 flex-1 break-words">{stream.errorMessage || "本次执行失败，请重试。"}
        {action && <span className="mt-1 block">{action === "rerun" ? "重新执行可能重复已完成的操作。" : "查询只恢复原命令的结果，不会重新执行工具。"}</span>}
      </p>
      <div className="flex shrink-0 items-center gap-2">
        {action && <button type="button" onClick={onRetry} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 font-medium tabular-nums hover:bg-rose-100" title={action === "rerun" ? "重新执行前将确认，可能重复之前的操作" : "查询原命令的执行结果"}>
          <RefreshCw size={13} aria-hidden="true" />
          {action === "rerun" ? "重新执行本轮" : stream.retryAt === undefined ? "查询执行结果" : `${seconds} 秒后查询 · 立即查询`}
        </button>}
        <button type="button" onClick={onCancel} className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-rose-100 focus-visible:outline focus-visible:outline-2" aria-label="关闭错误提示" title="移除失败回复并取消自动查询">
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
