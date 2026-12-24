"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowUp, BookOpen, Camera, ImagePlus, ChartBar, ChevronDown, Braces, Code2, FileCode2, Loader2, Menu, MessageCircle, Quote, Square, X } from "lucide-react";
import Link from "next/link";
import type { CodeProject } from "@/lib/code-repository-types";
import type { ChatImageAttachment } from "@/lib/chat-api";
import type { ReadingAction, ReadingMode } from "@/lib/reading-types";
import { getChatClipboardFiles, isChatImageFile } from "@/lib/chat-clipboard";
import { explanationStyles, maxShots, readingPrompt, shotLabel, type ExplanationStyle } from "@/lib/reading";

type Preview = ChatImageAttachment & { previewUrl: string };

export function ReadingHeader({ title, showChat, toggle }: { title: string; showChat: boolean; toggle: () => void }) {
  return <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
    <button className="lg:hidden" aria-label="打开工作台抽屉" onClick={() => window.dispatchEvent(new Event("aiagent:mobile-drawer-toggle"))}><Menu size={18}/></button>
    <Link href="/reading" className="flex shrink-0 items-center gap-2 text-sm text-slate-500 hover:text-blue-700"><BookOpen size={17}/>书架</Link>
    <span className="text-slate-300">/</span><h1 title={title} className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h1>
    <button className="shrink-0 rounded-lg bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 lg:hidden" onClick={toggle}>{showChat ? "查看书页" : "查看会话"}</button>
  </header>;
}

const welcome = {
  chat: ["想聊点什么？", "直接提问，也可以主动附上截图。普通聊天使用独立上下文。"],
  read: ["想读懂哪几页？", "截取 PDF 书页，或粘贴、拖入截图。先看这几页的要点，再听讲解和例子。"],
  code: ["把书里的思路用起来", "先用代码示例验证想法。选好项目后，可以明确指定要修改的功能。"],
};

export function ReadingWelcome({ mode }: { mode: ReadingMode }) {
  const Icon = mode === "chat" ? MessageCircle : mode === "code" ? Code2 : BookOpen;
  return <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto px-4 py-5 text-center">
    <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-blue-100 text-blue-700"><Icon size={23}/></div>
    <h2 className="mt-4 text-lg font-semibold text-slate-900">{welcome[mode][0]}</h2>
    <p className="mt-2 max-w-xs text-sm leading-6 text-slate-500">{welcome[mode][1]}</p>
  </div>;
}

export function ReadingComposer({ mode, setMode, page, uploading, capturePage, upload, style, setStyle, title, images, preview, remove, value, onChange, lastAnswer, projects, projectId,
  changeProject, modelPicker, send, sending, stop, stopping, disabled, imageReady }: {
  uploading: boolean; capturePage: () => void; upload: (files: File[]) => void;
  mode: ReadingMode; setMode: (mode: ReadingMode) => void; page: number;
  style: ExplanationStyle; setStyle: (style: ExplanationStyle) => void;
  title: string; images: Preview[]; preview: (image: Preview) => void; remove: (image: Preview) => void;
  value: string; onChange: (text: string) => void; lastAnswer?: string;
  projects: CodeProject[]; projectId: number | null; changeProject: (id: number | null) => void;
  modelPicker: ReactNode; send: (message: string, write: boolean) => void;
  sending: boolean; stop: () => void; stopping: boolean; disabled: boolean; imageReady: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState("");
  function addFiles(files: File[]) {
    if (!files.length) return;
    if (uploading) return setFileError("正在添加图片，请稍后再试。");
    if (!imageReady) return setFileError("请切换到支持原图的模型。");
    if (files.some(file => !isChatImageFile(file) || !file.size)) return setFileError("请添加 PNG、JPG、WebP 或 GIF 图片。");
    if (files.length + images.length > maxShots) return setFileError("每轮最多 10 张，还可添加 " + (maxShots - images.length) + " 张。");
    setFileError("");
    upload(files.map(file => /^第\d+页(选区)?\.jpg$/.test(file.name)
      ? new File([file], "外部-" + file.name, { type: file.type }) : file));
  }
  const [edit, setEdit] = useState(false);
  const writing = mode === "code" && edit && !!projectId;
  const action: ReadingAction = mode === "chat" ? "chat" : mode === "read" ? "explain" : writing ? "implement" : "example";
  const integrated = mode === "read" && style === "重点精读";
  const explainPage = integrated && !images.length && !value.trim();
  const ready = !disabled && !sending && !uploading && (explainPage || !!(value.trim() || images.length)) && (!writing || !!value.trim());
  const hint = mode === "chat" ? "独立聊天 · 仅使用本模式对话和主动发送的截图"
    : writing ? "本轮允许写入所选项目，请核对截图和改动要求。"
    : mode === "code" ? "只读示例 · 参考近期讲解，选择项目后可切换到修改代码"
    : integrated ? images.length ? "以所选截图为主 · 讲清概念、拆解原例、图解流程" : "以当前页为主 · 可粘贴或拖入图片，每轮最多 10 张"
    : "只读 · 可发送问题和所选截图，每轮最多 10 张";
  return <form aria-label="阅读输入区" className="relative mt-auto shrink-0 rounded-2xl border border-slate-200 bg-white p-3 text-xs shadow-[0_8px_32px_#0f172a0c]"
    onPaste={event => {
      const files = getChatClipboardFiles(event.clipboardData);
      if (files.length) { event.preventDefault(); addFiles(files); }
    }}
    onDragOver={event => {
      if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); }
    }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={event => {
      event.preventDefault();
      setDragging(false);
      addFiles(Array.from(event.dataTransfer.files));
    }}
    onSubmit={event => {
    event.preventDefault();
    if (!ready) return;
    setFileError("");
    send(readingPrompt(title, images.map(item => item.file_name), action, value, style, page), writing);
    setEdit(false);
  }}>
    {dragging && <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-50/95 text-sm font-medium text-blue-700">松开添加截图 · 还可添加 {maxShots - images.length} 张</div>}
    <div role="group" aria-label="对话模式" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
      {([["chat","普通聊天",MessageCircle],["read","阅读助手",BookOpen],["code","编程 Agent",Code2]] as const).map(([id,label,Icon]) =>
        <button key={id} type="button" aria-pressed={mode === id} disabled={sending}
          className="flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg py-2 font-medium text-slate-600 transition hover:text-blue-700 aria-pressed:bg-white aria-pressed:text-blue-700 aria-pressed:shadow-sm"
          onClick={() => { setEdit(false); setMode(id); }}><Icon size={14}/>{label}</button>)}
    </div>
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {mode === "code" && <>
        <button type="button" aria-pressed={!writing} className="flex items-center gap-1 rounded-md px-2 py-2 text-slate-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
          onClick={() => setEdit(false)}><Code2 size={14}/>代码示例</button>
        <button type="button" aria-pressed={writing} disabled={!projectId || sending} title="选择项目并填写具体改动后可使用"
          className="flex items-center gap-1 rounded-md px-2 py-2 text-slate-600 disabled:opacity-40 aria-pressed:bg-amber-50 aria-pressed:text-amber-800"
          onClick={() => setEdit(true)}><FileCode2 size={14}/>修改代码</button>
      </>}
      {action === "explain" && <label className="relative flex items-center rounded-md bg-slate-50 text-slate-700 hover:bg-slate-100">
        <ChartBar size={14} className="pointer-events-none absolute left-2 text-blue-600"/>
        <select aria-label="讲解方式" className="cursor-pointer appearance-none rounded-md bg-transparent py-2 pl-7 pr-6 focus-visible:outline-blue-500"
          value={style} onChange={event => setStyle(event.target.value as ExplanationStyle)}>
          {explanationStyles.map(name => <option key={name}>{name}</option>)}
        </select>
        <ChevronDown size={13} className="pointer-events-none absolute right-1.5"/>
      </label>}
      {integrated && <span className="px-1 text-slate-500">{images.length ? "已选 " + images.length + " / 10 张" : "当前第 " + page + " 页"}</span>}
      {mode !== "chat" && lastAnswer && !sending && <button type="button" title="将上一条回答插入草稿，可在切换项目前编辑" className="ml-auto flex items-center gap-1 rounded-md px-2 py-2 text-slate-500 hover:bg-slate-100"
        onClick={() => onChange((value ? value + "\n\n" : "") + "参考上轮讲解：\n" + lastAnswer + "\n\n我的想法：")}><Quote size={13}/>引用上轮</button>}
    </div>
    {images.length > 0 && <div className="workspace-scroll mt-2 flex gap-2 overflow-x-auto pb-1" aria-label="待发送截图">
      {images.map((image,index) => <div key={image.id} className="relative shrink-0">
        <button type="button" className="w-[74px] cursor-zoom-in overflow-hidden rounded-lg border bg-slate-50" aria-label={"放大 " + image.file_name} onClick={() => preview(image)}>
          <img alt={image.file_name} src={image.previewUrl} className="h-16 w-full object-contain"/><span className="block truncate bg-slate-100 px-1 py-1 text-[11px]">{index + 1} · {shotLabel(image.file_name)}</span>
        </button>
        <button type="button" aria-label={"移除 " + image.file_name} className="absolute right-0 top-0 grid h-5 w-5 place-items-center rounded-full bg-slate-800/80 text-white" onClick={() => { setFileError(""); remove(image); }}><X size={13}/></button>
      </div>)}
    </div>}
    {fileError && <div role="alert" className="mt-1 text-rose-700">{fileError}</div>}
    {uploading && <div role="status" className="mt-2 flex items-center gap-2 text-blue-700"><Loader2 className="animate-spin" size={14}/>正在添加图片…</div>}
    <textarea value={value} onChange={e => onChange(e.target.value)} aria-label="阅读问题" rows={3} className="mt-1 block max-h-44 min-h-16 w-full resize-y bg-transparent p-2 pr-14 text-sm leading-6 outline-none lg:pr-2 placeholder:text-slate-400"
      placeholder={writing ? "写下要改什么，例如为订单接口增加幂等校验…" : mode === "chat" ? "直接提问，或附上你想讨论的截图…" : mode === "code" ? "想用代码验证哪个思路？" : integrated ? images.length ? "直接发送讲解这些截图，或指出你想弄懂的部分…" : "粘贴截图，或问问当前页…" : "提问，或从书页添加截图…"}
      onKeyDown={event => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !writing) {
          event.preventDefault(); event.currentTarget.form?.requestSubmit();
        }
      }}/>
    <div className="flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2">
      <input hidden type="file" ref={picker} multiple accept="image/png,image/jpeg,image/gif,image/webp" aria-label="选择截图" onChange={event => {
        addFiles(Array.from(event.target.files ?? [])); event.target.value = "";
      }}/>
      <button className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40"
        type="button" aria-label="添加图片" title="选择图片，也可粘贴或拖放" disabled={!imageReady || uploading || images.length >= maxShots} onClick={() => picker.current?.click()}><ImagePlus size={17}/></button>
      {mode === "read" && <button className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40"
        type="button" aria-label="添加当前页截图" title={"截取第 " + page + " 页到会话"} disabled={!imageReady || uploading || images.length >= maxShots} onClick={() => { setFileError(""); capturePage(); }}><Camera size={17}/></button>}
      {mode !== "chat" && <label className="flex min-w-0 max-w-[33%] items-center gap-1 rounded-lg px-1 py-1 text-slate-700 hover:bg-slate-50">
        <Braces size={14} className="shrink-0"/><select aria-label="关联项目" disabled={uploading} className="h-7 min-w-0 max-w-36 truncate bg-transparent" value={projectId ?? ""} onChange={e => changeProject(Number(e.target.value) || null)}>
          <option value="">不关联项目</option>{projects.map(project => <option key={project.id} value={project.id}>{project.display_name}</option>)}
        </select>
      </label>}
      <div className="ml-auto flex min-w-0 flex-1 justify-end">{modelPicker}</div>
      {sending ? <button type="button" disabled={stopping} aria-label="停止生成" onClick={stop} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-rose-600 text-white">{stopping ? <Loader2 size={15}/> : <Square size={14}/>}</button>
        : <button type="submit" disabled={!ready} aria-label={writing ? "发送并修改代码" : "发送阅读问题"} className="flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl bg-blue-600 px-2.5 text-white disabled:bg-slate-300">{writing ? "确认修改" : explainPage ? "讲解本页" : <ArrowUp size={16}/>}</button>}
    </div>
    <p className={`mt-1.5 text-[11px] leading-5 ${writing ? "text-amber-700" : "text-slate-500"}`}>
      {hint}{!imageReady && !writing && " · 当前模型不支持原图"}
    </p>
  </form>;
}
