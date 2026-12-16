"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, LoaderCircle, Paperclip, PencilRuler, Plus, X } from "lucide-react";
import { ChatDrawingDialog } from "@/components/chat/ChatDrawingDialog";
import { ImageLightbox } from "@/components/chat/KnowledgeChatHome";
import { getChatClipboardFiles, isChatImageFile } from "@/lib/chat-clipboard";
import { chatImagePreviewUrl, deleteChatFile, deleteChatImage, uploadChatDrawing, uploadChatFile, uploadChatImage, type ChatImageAttachment } from "@/lib/chat-api";
import type { BotMedia } from "@/lib/bot-types";

type Preview = ChatImageAttachment & { previewUrl: string };
const empty: BotMedia = { images: [], files: [] };

export function useBotAttachments(busy: boolean, active: boolean) {
  const [media, setMedia] = useState<BotMedia>(empty);
  const [preview, show] = useState<Preview | null>(null);
  const [drawing, draw] = useState(false);
  const [menu, open] = useState(false);
  const [uploading, upload] = useState(false);
  const [error, warn] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const scope = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const locked = uploading || busy;
  useEffect(() => {
    if (!active) { open(false); draw(false); show(null); }
    return () => { ++generation.current; };
  }, [active]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => { if (!scope.current?.contains(event.target as Node)) open(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") open(false); };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [menu]);
  async function add(items: File[]) {
    if (locked || !items.length) return;
    const version = generation.current;
    const count = items.filter(isChatImageFile).length;
    if (count + media.images.length > 4 || items.length - count + media.files.length > 4)
      return warn("每轮最多添加 4 张图片和 4 个文件。");
    if (items.some(item => !item.size)) return warn("附件为空，请通过文件选择器重试。");
    warn(""); upload(true);
    try {
      for (const item of items) {
        if (isChatImageFile(item)) {
          const img = await uploadChatImage(item);
          if (version !== generation.current) { await deleteChatImage(img.id); return; }
          setMedia(prev => ({ ...prev, images: [...prev.images, img] }));
        } else {
          const doc = await uploadChatFile(item);
          if (version !== generation.current) { await deleteChatFile(doc.id); return; }
          setMedia(prev => ({ ...prev, files: [...prev.files, doc] }));
        }
      }
    } catch (e) { if (version === generation.current) warn((e as Error).message); }
    finally { upload(false); }
  }
  function remove(id: string, kind: "images" | "files") {
    setMedia(prev => ({ ...prev, [kind]: prev[kind].filter(item => item.id !== id) }));
    void (kind === "images" ? deleteChatImage(id) : deleteChatFile(id)).catch(() => {});
    warn("");
  }
  const has = media.images.length + media.files.length > 0;
  const tray = <>
    {has && <div className="mb-2 flex max-h-40 flex-wrap gap-2 overflow-y-auto border-b border-slate-100 p-1 pb-3">
      {media.images.map(img => {
        const url = chatImagePreviewUrl(img.id);
        return <div key={img.id} className="relative">
          <button type="button" aria-label={"预览 " + img.file_name} onClick={() => show({ ...img, previewUrl: url })}>
            <img className="size-16 rounded-xl border object-cover" src={url} alt={img.file_name}/>
          </button>
          <button type="button" disabled={locked} aria-label={"移除 " + img.file_name} onClick={() => remove(img.id, "images")}
            className="absolute -right-1 -top-1 rounded-full bg-slate-800 p-0.5 text-white"><X size={13}/></button>
        </div>;
      })}
      {media.files.map(doc => <div key={doc.id} className="flex min-w-0 max-w-56 items-center gap-2 rounded-xl border px-3 py-2 text-xs">
        <FileText size={17} className="shrink-0 text-blue-600"/><span className="truncate">{doc.file_name}</span>
        <button type="button" disabled={locked} aria-label={"移除 " + doc.file_name} onClick={() => remove(doc.id, "files")}><X size={13}/></button>
      </div>)}
    </div>}
    {error && <p className="mb-1 text-xs text-red-600" role="alert">{error}</p>}
    <input type="file" multiple ref={file} className="hidden" aria-label="上传聊天附件"
      accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.doc,.docx,.xls,.xlt,.xlsx,.xlsm,.xlsb,.xltx,.xltm,.ppt,.pptx,.html,.htm,.md,.markdown,.txt,.csv,.tsv,.rtf,.epub,.json,.jsonl,.xml,.yaml,.yml,.zip,.rar,.dll"
      onChange={e => { void add(Array.from(e.target.files ?? [])); e.target.value = ""; }}/>
  </>;
  const button = <div ref={scope} className="relative shrink-0">
    <button type="button" aria-label="添加到聊天" aria-expanded={menu} disabled={locked} onClick={() => open(!menu)}
      className="grid size-9 place-items-center rounded-xl text-slate-500 hover:bg-blue-50 hover:text-blue-600">
      {uploading ? <LoaderCircle size={17} className="animate-spin"/> : <Plus size={19}/>}
    </button>
    {menu && <div role="menu" className="absolute bottom-11 left-0 z-30 w-[min(280px,76vw)] space-y-1 rounded-xl border bg-white p-2 shadow-xl">
      <button type="button" role="menuitem" onClick={() => { open(false); file.current?.click(); }}
        className="flex w-full items-center gap-3 rounded-lg p-2.5 text-left text-sm hover:bg-slate-100">
        <Paperclip size={16}/><span>文件和图片<small className="block text-slate-500">上传、粘贴或拖入附件</small></span>
      </button>
      <button type="button" role="menuitem" onClick={() => { open(false); draw(true); }}
        className="flex w-full items-center gap-3 rounded-lg p-2.5 text-left text-sm hover:bg-slate-100">
        <PencilRuler size={16} className="text-teal-700"/><span>绘图<small className="block text-slate-500">绘制原型草图或架构图</small></span>
      </button>
    </div>}
  </div>;
  const dialogs = <>
    {preview && <ImageLightbox attachment={preview} onClose={() => show(null)}/>}
    {drawing && <ChatDrawingDialog attachmentFull={media.images.length >= 4} onClose={() => draw(false)}
      onSave={async (item, signal) => {
        const version = generation.current;
        const img = await uploadChatDrawing(item, signal);
        if (signal.aborted || generation.current !== version) return;
        setMedia(prev => ({ ...prev, images: [...prev.images, img] }));
      }}/>}
  </>;
  return { media, has, uploading, show, tray, button, dialogs, clear: () => { setMedia(empty); warn(""); },
    events: {
      onPaste(e: React.ClipboardEvent) {
        const items = getChatClipboardFiles(e.clipboardData);
        if (items.length) { e.preventDefault(); void add(items); }
      },
      onDragOver(e: React.DragEvent) { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); },
      onDrop(e: React.DragEvent) {
        if (e.dataTransfer.files.length) { e.preventDefault(); void add(Array.from(e.dataTransfer.files)); }
      },
    },
  };
}
