"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Cpu, LoaderCircle, Terminal } from "lucide-react";
import { ChatModelPicker, ChatModelPickerButton, type ChatModelGroup } from "@/components/chat/ChatModelPicker";
import { bots } from "@/lib/bot-api";
import type { BotModel, BotModelCatalog, BotRoom, BotSelection } from "@/lib/bot-types";

const effortLabel: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最高",
};
export function useBotModels(enabled = true) {
  const [catalog, setCatalog] = useState<BotModelCatalog>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    bots.models().then(value => { if (active) setCatalog(value); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [version, enabled]);
  return { catalog, error, retry: () => { setError(""); setCatalog(undefined); setVersion(v => v + 1); } };
}
export function selection(model?: BotModel): BotSelection {
  return { model: model?.id || "", effort: model?.defaultEffort || null };
}
export function modelLabel(id: string, effort: string | null, catalog?: BotModelCatalog) {
  const name = catalog?.models.find(m => m.id === id)?.name;
  const label = id.startsWith("codex:") ? "Codex · " + (name || id.slice(6)) : name || "普通模型";
  return label + (effort ? " · " + (effortLabel[effort] || effort) : "");
}
type PickerProps = {
  source: ReturnType<typeof useBotModels>; value: BotSelection; change: (value: BotSelection) => void;
};
export function BotModelPicker({ source, value, change }: PickerProps) {
  const { catalog, error, retry } = source;
  if (error) return <p role="alert" className="text-xs text-red-600">{error} <button type="button" className="underline" onClick={retry}>重试</button></p>;
  if (!catalog) return <p className="flex items-center gap-2 py-3 text-sm text-slate-500"><LoaderCircle size={15} className="animate-spin"/>正在检查 Codex 和模型配置…</p>;
  const current = catalog.models.find(m => m.id === value.model);
  const field = "mt-1.5 block w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm text-slate-800 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100";
  return <div className="space-y-3 text-xs text-slate-600">
    <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
      {(["codex", "llm"] as const).map(key => {
        const first = catalog.models.find(m => m.provider === key);
        const Icon = key === "codex" ? Terminal : Cpu;
        return <button type="button" key={key} disabled={!first} aria-pressed={current?.provider === key}
          className={"flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm disabled:opacity-45 " +
            (current?.provider === key ? "bg-white font-medium text-blue-700 shadow-sm" : "hover:bg-white/60")}
          onClick={() => { if (current?.provider !== key) change(selection(first)); }}>
          <Icon size={15}/>{key === "codex" ? "Codex" : "普通模型"}
        </button>;
      })}
    </div>
    {catalog.codexUnavailable && <p className="leading-5 text-amber-700">{catalog.codexUnavailable} <button type="button" className="underline" onClick={retry}>重新检测</button></p>}
    {!current && <p className="leading-5">{catalog.models.length ? "原模型不可用，请重新选择。" : "暂无可用模型，请检查设置。"}</p>}
    {current && <div className="flex gap-3">
      <label className="min-w-0 flex-1">聊天模型
        <select className={field} value={current.id} onChange={event => change(selection(catalog.models.find(m => m.id === event.target.value)))}>
          {catalog.models.filter(m => m.provider === current.provider).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>
      {!!current.efforts?.length && <label className="w-24">推理强度
        <select className={field} value={value.effort || ""} onChange={event => change({ model: current.id, effort: event.target.value })}>
          {!current.efforts.includes(value.effort || "") && <option value={value.effort || ""} disabled>请选择</option>}
          {current.efforts.map(e => <option key={e} value={e}>{effortLabel[e] || e}</option>)}
        </select>
      </label>}
    </div>}
    {current?.provider === "codex" && <p className="leading-5 text-slate-500">使用后端 Codex CLI，在所属项目目录只读运行。</p>}
  </div>;
}

export function BotChatModel({ room, source, disabled, save }: {
  room: BotRoom; source: PickerProps["source"]; disabled: boolean; save: (next: BotSelection) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [draft, setDraft] = useState<BotSelection>();
  const { catalog, error, retry } = source;
  if (error) return <button type="button" title={error} onClick={retry} className="text-xs text-red-600">重新加载模型</button>;
  if (!catalog) return <LoaderCircle size={15} className="animate-spin text-slate-400"/>;
  const value = draft ?? room;
  const current = catalog.models.find(m => m.id === value.model);
  const groups: ChatModelGroup[] = (["codex", "llm"] as const).map(key => ({
    id: key === "codex" ? "codex" : "",
    label: key === "codex" ? "Codex" : "普通模型",
    unavailable: key === "codex" ? catalog.codexUnavailable ?? undefined : undefined,
    models: catalog.models.filter(m => m.provider === key).map(m => ({ id: m.id, label: m.name })),
  }));
  const provider = value.model.startsWith("codex:") ? "codex" : "";
  return <>
    <ChatModelPickerButton provider={provider} label={current?.name ?? modelLabel(value.model, null, catalog)}
      effort={value.effort ? effortLabel[value.effort] ?? value.effort : undefined} open={!!anchor}
      disabled={disabled} onOpen={setAnchor}/>
    {anchor && createPortal(<ChatModelPicker anchor={anchor} groups={groups} activeProvider={provider} activeModelId={value.model}
      reasoning={{
        options: (current?.efforts ?? []).map(id => ({ id, label: effortLabel[id] ?? id })),
        selected: value.effort ?? "", locked: disabled,
        onSelect: effort => setDraft({ model: value.model, effort }),
      }}
      onSelect={(_, id) => {
        if (id !== value.model) setDraft(selection(catalog.models.find(m => m.id === id)));
      }}
      onClose={() => {
        setAnchor(null);
        setDraft(undefined);
        if (draft && (draft.model !== room.model || draft.effort !== room.effort)) save(draft);
      }}/>, document.body)}
  </>;
}
