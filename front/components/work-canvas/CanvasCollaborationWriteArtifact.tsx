import { useEffect, useState } from "react";
import { getCollaborationChangeSet, getCollaborationWriteDiff, registerCollaborationChangeSet } from "@/lib/work-canvas-api";
import type { GitWorkspaceDiff } from "@/lib/code-repository-types";
import type { CollaborationDeliveryReceipt, CollaborationWriteArtifact } from "@/lib/work-canvas-types";

const deliveryLabels: Record<string, string> = {
  pending_approval: "待交付审批",
  approved: "已批准，待推送",
  delivery_failed: "推送待重试",
  rejected: "交付审批未通过",
};

export function CanvasCollaborationWriteArtifact({ canvasId, runId, nodeId, artifact, accepted }: {
  canvasId: string; runId: string; nodeId: string; artifact: CollaborationWriteArtifact; accepted: boolean;
}) {
  const [file, setFile] = useState("");
  const [result, setResult] = useState<{ file: string; diff?: GitWorkspaceDiff; error?: string }>();
  const [expanded, setExpanded] = useState(false);
  const [receipt, setReceipt] = useState<CollaborationDeliveryReceipt | null>();
  const [loadError, setLoadError] = useState("");
  const [deliveryError, setDeliveryError] = useState("");
  const [registering, setRegistering] = useState(false);
  const canRegister = accepted && artifact.diff_valid && artifact.files.length > 0;

  useEffect(() => {
    if (!file) return;
    const controller = new AbortController();
    void getCollaborationWriteDiff(canvasId, runId, nodeId, file, controller.signal)
      .then(diff => { if (!controller.signal.aborted) setResult({ file, diff }); })
      .catch(value => { if (!controller.signal.aborted) setResult({ file, error: value instanceof Error ? value.message : "无法读取差异。" }); });
    return () => controller.abort();
  }, [canvasId, runId, nodeId, file]);

  useEffect(() => {
    if (!canRegister || !expanded || registering) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      void getCollaborationChangeSet(canvasId, runId, nodeId, request.signal)
        .then(value => { if (!request.signal.aborted) { setReceipt(value); setLoadError(""); } })
        .catch(value => { if (!request.signal.aborted) setLoadError(value instanceof Error ? value.message : "无法读取交付记录。"); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [canRegister, canvasId, expanded, nodeId, registering, runId]);

  const register = async () => {
    setRegistering(true);
    setDeliveryError("");
    try { setReceipt(await registerCollaborationChangeSet(canvasId, runId, nodeId)); }
    catch (value) { setDeliveryError(value instanceof Error ? value.message : "无法创建交付变更集。"); }
    finally { setRegistering(false); }
  };

  const visible = file && result?.file === file ? result : undefined;
  return <details onToggle={event => setExpanded(event.currentTarget.open)} className="mt-2 rounded-md bg-slate-50 p-2 text-xs text-slate-700">
    <summary className="cursor-pointer">隔离副本 · {artifact.files.length} 个变更文件</summary>
    <p className="mt-1">基线 <code>{artifact.base_head.slice(0, 12)}</code> · {artifact.diff_valid ? "Git 差异检查通过" : "Git 差异检查未通过"}</p>
    <p className="mt-1 break-all">快照 <code>{artifact.snapshot_sha256}</code></p>
    {artifact.files.length > 0 && <select aria-label="选择变更文件" value={file} onChange={event => { setFile(event.target.value); setResult(undefined); }}
      className="mt-2 max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5">
      <option value="">查看文件差异</option>
      {artifact.files.map(path => <option key={path} value={path}>{path}</option>)}
    </select>}
    {file && !visible && <p role="status" className="mt-2">正在读取差异…</p>}
    {visible?.error && <p role="alert" className="mt-2 text-rose-700">{visible.error}</p>}
    {visible?.diff && <>
      <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-slate-200 bg-white p-2">{visible.diff.content || "无可显示的文本差异。"}</pre>
      {visible.diff.is_truncated && <p className="mt-1">文件差异已截断。</p>}
    </>}
    {canRegister && <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2">
      {receipt ? <>
        <a className="font-medium text-blue-700 hover:underline" target="_blank" rel="noopener"
          href={`/deliveries?projectId=${receipt.project_id}&changeSetId=${receipt.change_set_id}`}>查看交付变更集 #{receipt.change_set_id}</a>
        {receipt.status === "delivered" && receipt.commit_sha
          ? <span className="break-all text-emerald-700">已交付到 <code>{receipt.branch}</code> · <code title={receipt.commit_sha}>{receipt.commit_sha.slice(0, 12)}</code></span>
          : <span>{deliveryLabels[receipt.status ?? ""] ?? "等待交付回执"}</span>}
      </> : receipt === null && <button type="button" className="rounded-md border border-blue-200 bg-white px-2 py-1 text-blue-700 disabled:opacity-50"
        disabled={registering} onClick={() => void register()}>{registering ? "正在生成变更集…" : "创建交付变更集"}</button>}
      {receipt === undefined && !loadError && <span role="status">正在查询交付记录…</span>}
      {loadError && <p role="alert" className="w-full text-rose-700">{loadError}</p>}
      {deliveryError && <p role="alert" className="w-full text-rose-700">{deliveryError}</p>}
    </div>}
  </details>;
}
