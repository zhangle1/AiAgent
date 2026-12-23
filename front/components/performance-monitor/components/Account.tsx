import { useState, useEffect, useRef, type ReactNode } from "react";
import { Timer, Type, X } from "lucide-react";
import { api } from "@/lib/performance-monitor-api";
import { setPlatformName, usePlatformName } from "../lib/branding";

export type Profile = { login: string; role: "user" | "admin"; seconds: number; provider: string };
export function Modal({
  title,
  close,
  children,
  large = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  large?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={"panel gm-modal" + (large ? " wizard" : "")}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="panel-head">
        <h2>{title}</h2>
        <button onClick={close} aria-label="关闭">
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function PlatformSettings() {
  const name = usePlatformName();
  const [draft, edit] = useState<string>();
  const [message, notify] = useState("");
  const [busy, wait] = useState(false);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="row">
          <Type size={17} />
          平台名称
        </h2>
      </div>
      <form
        className="setup"
        onSubmit={async (e) => {
          e.preventDefault();
          wait(true);
          notify("");
          try {
            const result = await api<{ name: string }>("branding", "PUT", {
              name: draft ?? name,
            });
            setPlatformName(result.name);
            edit(undefined);
            notify("名称已保存");
          } catch (e) {
            notify((e as Error).message);
          } finally {
            wait(false);
          }
        }}
      >
        <div className="row wrap col-span-full">
          <input
            aria-label="平台名称"
            className="w-64 max-w-full"
            required
            maxLength={24}
            disabled={busy}
            value={draft ?? name}
            onChange={(e) => {
              edit(e.target.value);
              notify("");
            }}
          />
          <button
            className="button primary"
            disabled={busy || !(draft ?? name).trim()}
          >
            保存名称
          </button>
          <span
            aria-live="polite"
            className={
              message === "名称已保存" ? "text-emerald-700" : "critical"
            }
          >
            {message}
          </span>
        </div>
        <p className="muted col-span-full">
          最多 24 个字符。监测工作台和导出文件名将使用这个名称。
        </p>
      </form>
    </section>
  );
}

export function Settings({
  user,
  update,
}: {
  user: Profile;
  update: (seconds: number) => void;
}) {
  const [message, set] = useState("");
  const [busy, wait] = useState(false);
  return (
    <>
      <PlatformSettings />
      <section className="panel">
        <div className="panel-head">
          <h2 className="row">
            <Timer size={17} />
            采样设置
          </h2>
          <span className="muted">主库 · {user.provider}</span>
        </div>
        <form
          className="setup"
          onSubmit={async (e) => {
            e.preventDefault();
            const seconds = Number(
              new FormData(e.currentTarget).get("seconds"),
            );
            wait(true);
            try {
              await api("settings", "PUT", { seconds });
              update(seconds);
              set("已保存，每 " + seconds + " 秒采样一次");
            } catch (e) {
              set((e as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          <div className="row wrap col-span-full">
            <label htmlFor="seconds">数据库采样间隔</label>
            <input
              id="seconds"
              className="w-24"
              type="number"
              min={2}
              max={300}
              required
              name="seconds"
              defaultValue={user.seconds}
              onChange={() => set("")}
            />{" "}
            秒
            <button className="button primary" disabled={busy}>
              保存设置
            </button>
            <span role="status">{message}</span>
          </div>
          <p className="muted col-span-full">
            可设为 2 至 300
            秒，仅影响已启用的实例。暂停的实例不会自动恢复，主机探针按原间隔独立上报。
          </p>
        </form>
      </section>
    </>
  );
}
