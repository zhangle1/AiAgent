import { FileSpreadsheet } from "lucide-react";
import { useState } from "react";
export default function ExcelButton({
  run,
  disabled = false,
}: {
  run: () => Promise<void>;
  disabled?: boolean;
}) {
  const [busy, set] = useState(false);
  return (
    <button
      className="button primary"
      disabled={busy || disabled}
      onClick={async () => {
        set(true);
        try {
          await run();
        } catch (e) {
          alert("导出失败，请缩小时间范围后重试。" + (e as Error).message);
        } finally {
          set(false);
        }
      }}
    >
      <FileSpreadsheet size={16} />
      {busy ? "正在生成…" : "导出 Excel"}
    </button>
  );
}
