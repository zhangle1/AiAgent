import { useState } from "react";
import { Pause, Play } from "lucide-react";
import { api, type Target } from "@/lib/performance-monitor-api";

export function SamplingButton({ target, disabled, onChange }: {
  target: Target;
  disabled?: boolean;
  onChange: (item: Target) => void;
}) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  async function toggle() {
    wait(true);
    fail("");
    try {
      onChange(await api<Target>("targets/" + target.id + "/sampling", "PUT", { paused: !target.paused }));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return <>
    <button type="button" className="link" onClick={toggle} disabled={disabled || busy}
      title={target.paused ? "恢复此实例的后台采集" : "停止此实例的后台采集，保留历史记录"}>
      {target.paused ? <Play size={14} /> : <Pause size={14} />}
      {busy ? "处理中…" : target.paused ? "恢复采集" : "暂停采集"}
    </button>
    {error && <span role="alert" className="critical">{error}</span>}
  </>;
}
