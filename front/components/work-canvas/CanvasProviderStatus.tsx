import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { getCodexProviderEnvironment, getDeepSeekProviderEnvironment, type AgentProviderEnvironment } from "@/lib/agent-provider-api";

type CanvasProvider = "codex" | "deepseek-harness";
type ProviderCheck = { phase: "checking" | "checked" | "failed"; environment?: AgentProviderEnvironment };
type ProviderChecks = Partial<Record<CanvasProvider, ProviderCheck>>;

const loaders = { codex: getCodexProviderEnvironment, "deepseek-harness": getDeepSeekProviderEnvironment };
const CanvasProviders = createContext<{ checks: ProviderChecks; check: (provider: CanvasProvider, refresh?: boolean) => void } | null>(null);

export function CanvasProviderStatus({ children }: { children: ReactNode }) {
  const [checks, setChecks] = useState<ProviderChecks>({});
  const pending = useRef(new Map<CanvasProvider, AbortController>());
  const checkedAt = useRef(new Map<CanvasProvider, number>());
  const check = useCallback((provider: CanvasProvider, refresh = false) => {
    if (pending.current.has(provider) || (!refresh && Date.now() - (checkedAt.current.get(provider) ?? 0) < 30_000)) return;
    const controller = new AbortController();
    pending.current.set(provider, controller);
    setChecks(current => ({ ...current, [provider]: { ...current[provider], phase: "checking" } }));
    void loaders[provider](controller.signal).then(environment => {
      if (controller.signal.aborted) return;
      if (environment.id !== provider || typeof environment.chat_supported !== "boolean") throw new Error("Invalid provider status");
      checkedAt.current.set(provider, Date.now());
      setChecks(current => ({ ...current, [provider]: { phase: "checked", environment } }));
    }).catch(() => {
      if (!controller.signal.aborted) setChecks(current => ({ ...current, [provider]: { ...current[provider], phase: "failed" } }));
    }).finally(() => {
      if (pending.current.get(provider) === controller) pending.current.delete(provider);
    });
  }, []);

  useEffect(() => {
    const running = pending.current;
    return () => {
      for (const controller of running.values()) controller.abort();
      running.clear();
    };
  }, []);

  return <CanvasProviders.Provider value={{ checks, check }}>{children}</CanvasProviders.Provider>;
}

export function useCanvasProviderStatus() {
  const status = useContext(CanvasProviders);
  if (!status) throw new Error("Canvas provider status is required");
  return status;
}

export function canvasProviderIssue(checks: ProviderChecks, agent: string, hasProject: boolean) {
  if (agent === "default") return "";
  if (agent === "codex") {
    const environment = checks.codex?.environment;
    return environment?.chat_supported === false ? environment.message || "Codex 启动器不可用。" : "";
  }
  if (agent !== "deepseek-harness") return "此 Agent 暂不可派单。";
  if (!hasProject) return "DeepSeek Harness 需要已登记的代码项目。";
  const state = checks[agent];
  if (state?.environment?.chat_supported) return "";
  return state?.environment?.message || (state?.phase === "failed" ? "无法确认 DeepSeek Harness 是否可用。" : "正在检查 DeepSeek Harness。");
}

export function CanvasProviderStatusDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { checks, check } = useCanvasProviderStatus();
  const dialog = useRef<HTMLDialogElement>(null);
  const providers = ["codex", "deepseek-harness"] as const;

  useEffect(() => {
    if (open) {
      if (!dialog.current?.open) dialog.current?.showModal();
      check("codex");
      check("deepseek-harness");
    } else if (dialog.current?.open) dialog.current.close();
  }, [open, check]);

  return <dialog ref={dialog} aria-labelledby="canvas-provider-status-title" onClose={onClose}
    className="m-auto max-h-[85dvh] w-[min(480px,calc(100%-2rem))] overflow-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/40">
    <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
      <h2 id="canvas-provider-status-title" className="flex-1 text-sm font-semibold">Agent 环境</h2>
      <button type="button" className="secondary-button" disabled={providers.some(provider => checks[provider]?.phase === "checking")}
        onClick={() => providers.forEach(provider => check(provider, true))}>重新检查</button>
      <button type="button" className="secondary-button" onClick={onClose}>关闭</button>
    </header>
    <div className="space-y-3 p-4 text-xs text-slate-600">
      {providers.map(provider => {
        const state = checks[provider];
        const environment = state?.environment;
        const codex = provider === "codex";
        const label = codex ? "Codex" : "DeepSeek Harness";
        const result = state?.phase === "checking" ? "检查中" : state?.phase === "failed" ? "未能确认" : environment?.chat_supported
          ? codex ? "启动器可用" : "启动器和配置就绪" : environment ? "环境未就绪" : "尚未检查";
        return <section key={provider} aria-label={label} className="rounded-lg border border-slate-200 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h3 className="text-sm font-medium text-slate-900">{label}</h3>
            <span role="status" className={environment?.chat_supported && state?.phase === "checked" ? "text-emerald-700" : "text-slate-600"}>{result}</span>
          </div>
          {state?.phase === "checked" && environment && <p className="mt-1">{environment.message}</p>}
          <p className="mt-1.5">{codex ? "支持后台执行、停止和只读排队。当前轮追加取决于会话能力。" : "支持只读协同、停止和下一轮排队。派单需要可访问的项目工作区。"}</p>
        </section>;
      })}
      <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5">
        <span className="text-sm font-medium text-slate-900">CodeBuddy</span><span>暂未接入协同派单</span>
      </div>
      <p>环境检查覆盖启动器和服务端配置。模型访问权限在实际执行时确认。</p>
    </div>
  </dialog>;
}
