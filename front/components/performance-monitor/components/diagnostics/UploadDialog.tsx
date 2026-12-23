import { useEffect, useRef, useState } from "react";
import { UploadCloud, X } from "lucide-react";
import { Upload, upload } from "../../lib/diagnostics";
export default function UploadDialog({
  close,
  done,
}: {
  close: () => void;
  done: (u: Upload, kind: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState("database");
  const [file, choose] = useState<File>();
  const [source, setSource] = useState("");
  const [error, fail] = useState("");
  const [busy, loading] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const example = JSON.stringify({
    at: Math.floor(Date.now() / 1000),
    level: "WARN",
    message: "执行超时",
    ...(kind === "database"
      ? { sid: 72, durationMs: 45000, sql: "SELECT * FROM orders WHERE id = ?" }
      : {}),
  });
  return (
    <dialog
      className="upload-dialog panel"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="panel-head">
        <h2>上传日志</h2>
        <button disabled={busy} onClick={close} aria-label="关闭">
          <X size={18} />
        </button>
      </div>
      <form
        className="space-y-4 px-5 pb-6"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          loading(true);
          fail("");
          try {
            const result = await upload(file, kind, source);
            done(result, kind);
          } catch (e) {
            fail((e as Error).message);
          } finally {
            loading(false);
          }
        }}
      >
        <div className="tabs">
          {[
            ["database", "数据库日志"],
            ["client", "客户端日志"],
            ["host", "探针采样"],
          ].map(([k, name]) => (
            <button
              key={k}
              type="button"
              className={kind === k ? "on" : ""}
              onClick={() => {
                setKind(k);
                fail("");
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <label className="block">
          来源标识
          <input
            required
            className="entry"
            value={source}
            placeholder={
              kind === "host" ? "与文件中的 hostId 一致" : "如 mes-db-01"
            }
            pattern={"[a-zA-Z0-9._\\-]{1,64}"}
            onChange={(e) => setSource(e.target.value)}
          />
        </label>
        <label className="dropzone">
          <UploadCloud size={26} />
          <b>{file?.name || "点击选择日志文件"}</b>
          <span className="muted">UTF-8 · 8 MiB 以内 · 最多 5000 行</span>
          <input
            aria-label="选择日志文件"
            type="file"
            required
            accept=".jsonl,.ndjson,.log,.txt"
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </label>
        {kind === "host" ? (
          <p className="muted">
            选择由探针 GUANMAI_RECORD_FILE 生成的 JSONL 文件。按主机 ID
            和采样秒去重，包含进程与网卡明细。
          </p>
        ) : (
          <div className="muted">
            支持最近 90 天的 JSONL 或每行以 YYYY-MM-DD HH:mm:ss
            开头的文本。无时区按北京时间。<pre>{example}</pre>
            上传后将保留 SQL 和日志原文，导出时也会包含原文。请勿上传不应保存的凭据。
          </div>
        )}
        {error && (
          <p className="critical" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy || !file} className="button primary w-full">
          {busy ? "正在导入…" : "导入并查看"}
        </button>
      </form>
    </dialog>
  );
}
