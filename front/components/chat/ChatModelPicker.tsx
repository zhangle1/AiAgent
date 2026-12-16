"use client";

import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { Bot, Check, ChevronDown, Cloud, Search, X, Zap } from "lucide-react";
import styles from "./ChatModelPicker.module.css";

export type ChatModelProvider = "codex" | "";

const providerIcons = {
  codex: Bot,
  "": Cloud,
};

export type ChatModelGroup = {
  id: ChatModelProvider;
  label: string;
  models: { id: string; label: string; description?: string }[];
  unavailable?: string;
  fixedModelId?: string;
};

export function ChatModelPickerButton({ provider, label, effort, fast, open, onOpen, disabled }: {
  disabled?: boolean;
  provider: ChatModelProvider;
  label: string;
  effort?: string;
  fast?: boolean;
  open: boolean;
  onOpen: (button: HTMLButtonElement) => void;
}) {
  const Icon = providerIcons[provider];
  return (
    <button type="button" disabled={disabled} aria-label="选择模型和智能体" aria-haspopup="dialog" aria-expanded={open}
      title={[label, effort && `推理${effort}`, fast && "Fast"].filter(Boolean).join(" · ")} onClick={event => onOpen(event.currentTarget)}
      className="flex h-9 min-w-0 max-w-52 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 aria-expanded:bg-slate-100">
      <Icon size={15} aria-hidden="true" className="shrink-0 text-violet-600" />
      <span className="truncate">{label}</span>
      {effort && <span className="hidden shrink-0 text-slate-500 min-[380px]:inline">{effort}</span>}
      {fast && <Zap size={12} role="img" aria-label="Fast 已开启" className="shrink-0 text-blue-600" />}
      <ChevronDown size={13} aria-hidden="true" className="shrink-0 text-slate-500" />
    </button>
  );
}

export function ChatModelPicker({ anchor, groups, activeProvider, activeModelId, reasoning, fast, onSelect, onClose }: {
  anchor: HTMLButtonElement;
  groups: ChatModelGroup[];
  activeProvider: ChatModelProvider;
  activeModelId: string;
  reasoning: { options: { id: string; label: string }[]; selected: string; locked: boolean; onSelect: (id: string) => void };
  fast?: { enabled: boolean; onToggle: () => void };
  onSelect: (provider: ChatModelProvider, modelId: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [provider, setProvider] = useState(activeProvider);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState({ left: 0, bottom: 0, height: 460 });
  const group = groups.find(item => item.id === provider) ?? groups[0];
  const search = query.trim().toLocaleLowerCase();
  const effortIndex = Math.max(0, reasoning.options.findIndex(option => option.id === reasoning.selected));
  const effort = reasoning.options[effortIndex];
  const effortSteps = Math.max(1, reasoning.options.length - 1);
  const options = (search ? groups : [group]).flatMap(item => item.models
    .filter(model => !search || [model.label, model.id, item.label].some(text => text.toLocaleLowerCase().includes(search)))
    .map(model => ({ group: item, model })));

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    function place() {
      const rect = anchor.getBoundingClientRect();
      const composer = anchor.closest("form")?.getBoundingClientRect();
      const top = composer && composer.top >= 260 ? composer.top : rect.top;
      const width = 416;
      const below = top < 260 && window.innerHeight - rect.bottom > top;
      const height = Math.min(460, Math.max(180, (below ? window.innerHeight - rect.bottom : top) - 20));
      setPosition({
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        bottom: below ? Math.max(12, window.innerHeight - rect.bottom - height - 8)
          : Math.max(12, Math.min(window.innerHeight - 192, window.innerHeight - top + 8)),
        height,
      });
    }
    place();
    dialog.showModal();
    if (window.matchMedia("(min-width: 1024px)").matches) searchRef.current?.focus();
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("resize", place); dialog.close(); };
  }, [anchor]);

  function selectGroup(next: ChatModelProvider) {
    setProvider(next);
    setQuery("");
  }

  function closeFromBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) onClose();
  }

  return (
    <dialog ref={dialogRef} aria-label="模型和智能体" onClick={closeFromBackdrop}
      onCancel={event => { event.preventDefault(); onClose(); }}
      style={{ "--picker-left": `${position.left}px`, "--picker-bottom": `${position.bottom}px`, "--picker-height": `${position.height}px` } as CSSProperties}
      className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[75dvh] w-full max-w-none overflow-hidden rounded-t-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/30 lg:inset-x-auto lg:bottom-[var(--picker-bottom)] lg:left-[var(--picker-left)] lg:max-h-[var(--picker-height)] lg:w-[416px] lg:rounded-xl lg:backdrop:bg-transparent">
      <div className="flex max-h-[75dvh] min-h-0 flex-col lg:max-h-[var(--picker-height)]">
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-100 px-3 py-2">
          <Search size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
          <input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)}
            placeholder="搜索模型和智能体" aria-label="搜索模型和智能体" className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none" />
          <button type="button" autoFocus aria-label="关闭模型选择" onClick={onClose} className="grid size-8 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100"><X size={16} /></button>
        </div>
        <div className="grid min-h-0 grid-cols-[3.25rem_minmax(0,1fr)]">
          <div role="tablist" aria-label="智能体类型" aria-orientation="vertical"
            className="flex flex-col gap-1 border-r border-slate-100 bg-slate-50 p-1.5"
            onKeyDown={event => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const next = (groups.indexOf(group) + (event.key === "ArrowDown" ? 1 : groups.length - 1)) % groups.length;
              selectGroup(groups[next].id);
              event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
            }}>
            {groups.map((item, index) => {
              const Icon = providerIcons[item.id];
              return <button key={item.id} type="button" role="tab" id={`${id}-tab-${index}`} title={item.label}
                aria-label={item.label} aria-selected={provider === item.id} aria-controls={`${id}-models`}
                tabIndex={provider === item.id ? 0 : -1} onClick={() => selectGroup(item.id)}
                className="grid min-h-10 place-items-center rounded-lg text-slate-600 hover:bg-slate-200/60 aria-selected:bg-blue-100 aria-selected:text-blue-700"><Icon size={18} aria-hidden="true" /></button>;
            })}
          </div>
          <div id={`${id}-models`} role="tabpanel" aria-labelledby={`${id}-tab-${groups.indexOf(group)}`} className="workspace-scroll min-h-0 overflow-y-auto p-2">
            <p className="px-2 pb-1 pt-0.5 text-xs font-semibold text-slate-500">{search ? "搜索结果" : group.label}</p>
            {!search && group.unavailable && <p className="px-2 py-3 text-sm leading-6 text-slate-500">{group.unavailable}</p>}
            {!options.length && (search || !group.unavailable) && <p className="px-2 py-3 text-sm text-slate-500">{search ? "没有匹配的模型或智能体。" : "暂无可用模型。"}</p>}
            {options.map(({ group: item, model }) => {
              const selected = activeProvider === item.id && activeModelId === model.id;
              const disabled = Boolean(item.unavailable || (item.fixedModelId !== undefined && item.fixedModelId !== model.id));
              return <button key={`${item.id}:${model.id}`} type="button" aria-pressed={selected} disabled={disabled}
                onClick={() => { onSelect(item.id, model.id); selectGroup(item.id); }} title={model.description}
                className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 disabled:cursor-not-allowed disabled:opacity-45">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{model.label}</span>
                  {search && <span className="block truncate text-xs text-slate-500">{item.label}</span>}
                </span>
                {selected && <Check size={16} className="shrink-0" aria-hidden="true" />}
              </button>;
            })}
            {!search && group.fixedModelId !== undefined && <p className="px-2 pt-1 text-xs text-slate-500">管理员已固定模型</p>}
          </div>
        </div>
        {!search && provider === "codex" && activeProvider === "codex" && (effort || fast) &&
          <div className="flex shrink-0 items-center gap-3 border-t border-slate-100 bg-slate-50 px-3 py-2 pb-[max(.5rem,env(safe-area-inset-bottom))] lg:pb-2">
            {effort && (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="w-14 shrink-0 text-xs font-medium text-slate-600">推理 {effort.label}</span>
                <div className="relative flex h-8 min-w-0 flex-1 items-center"
                  style={{ "--effort-progress": `${effortIndex / effortSteps * 100}%` } as CSSProperties}>
                  <div aria-hidden="true" className={styles.effortTrack}>
                    {reasoning.options.map((option, index) => (
                      <span key={option.id} className={styles.effortTick} data-passed={index <= effortIndex}
                        style={{ left: `${index / effortSteps * 100}%` }} />
                    ))}
                  </div>
                  <input type="range" aria-label="推理强度" aria-valuetext={effort.label}
                    min={0} max={effortSteps} step={1} value={effortIndex}
                    disabled={reasoning.locked || reasoning.options.length < 2}
                    onChange={event => reasoning.onSelect(reasoning.options[event.currentTarget.valueAsNumber].id)}
                    className={styles.effortInput} />
                </div>
              </div>
            )}
            {fast && <button type="button" aria-pressed={fast.enabled} onClick={fast.onToggle} title="为本轮请求 Codex Fast"
              className="ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-200 aria-pressed:bg-blue-100 aria-pressed:text-blue-800">
              <Zap size={14} aria-hidden="true" /> Fast
            </button>}
          </div>}
      </div>
    </dialog>
  );
}
