"use client";

import { createContext, useContext, isValidElement, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Copy, FileCode2, Files, Loader2, PanelRightOpen } from "lucide-react";
import type { Element } from "hast";
import type { Parent, Root, RootContent } from "mdast";
import { readingVisualFromPre } from "@/components/reading/ReadingVisual";
import { ChatDocumentCard } from "@/components/chat/ChatDocumentCard";
import { localZipReference, packageDownloadFromHref } from "@/lib/chat-packaging";
import { ChatPackageDownload } from "@/components/chat/ChatPackageDownload";
import { runtimeTestFromHref } from "@/lib/chat-runtime";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { knowledgeChapterFromHref, stagedKnowledgeChapter, type KnowledgeChapterReference } from "@/lib/knowledge-api";
import { ArchitectureDiagram, architectureSourceFromPre } from "@/components/chat/visualization/ArchitectureDiagram";
import { MermaidDiagram, mermaidSourceFromPre } from "@/components/chat/MermaidDiagram";

type MarkdownMessageProps = {
  reading?: boolean;
  streaming?: boolean;
  content: string;
  projectId?: number | null;
  onOpenCodeFile?: (reference: string) => Promise<void>;
  onOpenProjectMarkdownDocument?: (fileName: string) => void;
  onOpenKnowledgeChapter?: (chapter: KnowledgeChapterReference) => void;
  scopedKnowledgeChapters?: ReadonlyMap<string, KnowledgeChapterReference | null>;
};

type CodeReferenceCandidate = {
  reference: string;
  label?: string;
};

const sourceFilePattern = /(?:^|[\\/])?[^\\/\s]+\.(?:cs|csproj|sln|slnf|ts|tsx|js|jsx|mjs|cjs|vue|kt|kts|py|java|go|rs|php|sql|json|xml|yml|yaml|md|markdown|html|htm|cshtml|razor|config|env)(?:(?::|#L)[1-9]\d{0,8})?$/i;
const fileReferenceInText = /(?:[a-z]:)?(?:[^\s`[\](),，。；！？]+[\\/])*[^\s`[\](),，。；！？]+\.(?:cs|csproj|sln|slnf|ts|tsx|js|jsx|mjs|cjs|vue|kt|kts|py|java|go|rs|php|sql|json|jsonl|xml|yml|yaml|md|markdown|html|htm|txt|csv|pdf|docx?|xlsx?|pptx?|rtf|cshtml|razor|config|env)(?:#L[1-9]\d{0,8}(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:[1-9]\d{0,8}(?::\d+|-\d+(?::\d+)?)?)?(?![\w.])/gi;

function domProps(props: Record<string, any>) {
  const { node, ...rest } = props;
  void node;
  return rest;
}

function readChildrenText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(readChildrenText).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) return readChildrenText(children.props.children);
  return "";
}

function fileListHeadingClass(children: ReactNode): string {
  return /^(?:involved files|files involved|涉及文件|相关文件)[：:]?$/i.test(readChildrenText(children).trim())
    ? "[&:has(+[data-code-reference-list])]:sr-only"
    : "";
}

function CodeBlock({ children, ...props }: { children: ReactNode } & React.HTMLAttributes<HTMLPreElement>) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const codeText = readChildrenText(children).replace(/\n$/, "");

  const copyCode = async () => {
    setCopied(false);
    setCopyFailed(false);
    try {
      try {
        await navigator.clipboard.writeText(codeText);
      } catch {
        const textarea = document.createElement("textarea");
        const activeElement = document.activeElement;
        textarea.value = codeText;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        try {
          textarea.focus();
          textarea.select();
          if (!document.execCommand("copy")) throw new Error("Copy failed");
        } finally {
          textarea.remove();
          if (activeElement instanceof HTMLElement) activeElement.focus({ preventScroll: true });
        }
      }
    } catch {
      setCopyFailed(true);
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group relative my-4">
      <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-3 pr-20 text-[12px] leading-6 text-zinc-50 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-inherit" {...props}>
        {children}
      </pre>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void copyCode()}
        className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-zinc-800/90 px-2 py-1 text-[11px] text-zinc-200 opacity-0 shadow-sm transition hover:bg-zinc-700 hover:text-white group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        aria-label="复制代码"
        title={copyFailed ? "复制失败，请选择代码后手动复制" : "复制代码"}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
        {copied ? "已复制" : copyFailed ? "复制失败" : "复制"}
      </button>
      <span role="status" className="sr-only">{copyFailed ? "复制失败，请选择代码后手动复制" : copied ? "已复制代码" : ""}</span>
    </div>
  );
}

// Stable identity keeps diagrams mounted while the surrounding message updates.
function MarkdownPre({ children, ...props }: { children?: ReactNode }) {
  const architecture = architectureSourceFromPre(children);
  if (architecture !== null) return <ArchitectureDiagram source={architecture} />;
  const chart = mermaidSourceFromPre(children);
  return chart ? <MermaidDiagram chart={chart} /> : <CodeBlock {...domProps(props)}><code>{readChildrenText(children)}</code></CodeBlock>;
}

const ReadingStream = createContext<string | null>(null);

function ReadingPre(props: { children?: ReactNode; node?: Element }) {
  const stream = useContext(ReadingStream);
  const chart = mermaidSourceFromPre(props.children);
  if (chart) {
    // Markdown accepts an unfinished fence at EOF. Wait for its closing line before parsing Mermaid.
    if (stream !== null) {
      const position = props.node?.position;
      const block = position ? stream.slice(position.start.offset, position.end.offset) : "";
      const fence = block.match(/^(`{3,}|~{3,})/)?.[1];
      const lastLine = block.slice(block.lastIndexOf("\n") + 1).trim();
      if (!fence || !lastLine.startsWith(fence) || !/^(`+|~+)$/.test(lastLine)) {
        return <div role="status" className="my-3 rounded-xl border border-zinc-200 p-4 text-xs text-slate-500">正在绘制流程图…</div>;
      }
    }
    return <MermaidDiagram chart={chart} reading/>;
  }
  return readingVisualFromPre(props.children, stream !== null) ?? <MarkdownPre {...props}/>;
}

function normalizeCodeLocation(value: string): string {
  return value.replace(/#L([1-9]\d{0,8})(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, ':$1')
    .replace(/:([1-9]\d{0,8})(?::\d+|-\d+(?::\d+)?)$/, ':$1');
}

function decodeReference(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function codeReferenceFromHref(href?: string): CodeReferenceCandidate | null {
  if (!href || href.startsWith("/api/") || href.startsWith("//")) return null;
  if (href.startsWith("aiagent://code-file?")) {
    try {
      const url = new URL(href);
      const path = url.searchParams.get("path");
      const line = url.searchParams.get("line");
      if (!path) return null;
      return { reference: line && /^[1-9]\d{0,8}$/.test(line) ? `${path}:${line}` : normalizeCodeLocation(path) };
    } catch {
      return null;
    }
  }
  if (/^file:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.hostname) return null;
      href = url.pathname.replace(/^\/([a-z]:\/)/i, "$1") + url.hash;
    } catch {
      return null;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return null;

  const reference = normalizeCodeLocation(decodeReference(href).trim()).replace(/^\/([a-z]:[\\/])/i, "$1");
  return sourceFilePattern.test(reference) || markdownDocumentReferenceFromText(reference) ? { reference } : null;
}

function codeReferenceFromText(value: string): CodeReferenceCandidate | null {
  const reference = normalizeCodeLocation(value.trim());
  return !reference.includes("\n") && sourceFilePattern.test(reference) ? codeReferenceFromHref(reference) : null;
}

function documentDownloadReference(href: string | undefined, projectId?: number | null): string | null {
  if (!href || !projectId || !href.startsWith(`/api/v1/code-repositories/projects/${projectId}/markdown-documents/download?`)) return null;
  const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
  const repository = params.get("repository_name");
  const path = params.get("path");
  return repository && path && markdownDocumentReferenceFromText(path) ? `${repository}/${path}` : null;
}

function markdownDocumentReferenceFromText(value: string): string | null {
  const reference = normalizeCodeLocation(value.trim());
  if (reference.startsWith("//") || (/^[a-z][a-z\d+.-]*:/i.test(reference) && !/^[a-z]:[\\/]/i.test(reference))) return null;
  return !reference.includes("\n") && /\.(?:md|markdown|txt|csv|json|jsonl|xml|ya?ml|html?|pdf|docx?|xlsx?|pptx?|rtf)(?:(?::|#L)[1-9]\d{0,8})?$/i.test(reference) ? reference : null;
}

function remarkAgentFileReferences() {
  function visit(parent: Parent) {
    parent.children = parent.children.flatMap((node): RootContent[] => {
      if (node.type !== "text") {
        if (node.type !== "link" && node.type !== "linkReference" && "children" in node) visit(node);
        return [node];
      }
      const parts: RootContent[] = [];
      let offset = 0;
      for (const match of node.value.matchAll(fileReferenceInText)) {
        const label = match[0];
        const candidate = codeReferenceFromHref(label);
        if (!candidate || label.includes("://")) continue;
        const index = match.index ?? 0;
        if (index > offset) parts.push({ type: "text", value: node.value.slice(offset, index) });
        parts.push({ type: "link", url: `aiagent://code-file?path=${encodeURIComponent(candidate.reference)}`, children: [{ type: "text", value: label }] });
        offset = index + label.length;
      }
      if (!parts.length) return [node];
      if (offset < node.value.length) parts.push({ type: "text", value: node.value.slice(offset) });
      return parts;
    });
  }
  return (tree: Root) => visit(tree);
}

function soleChildElement(node?: Element): Element | undefined {
  const children = node?.children.filter(child => child.type !== "text" || child.value.trim()) ?? [];
  return children.length === 1 && children[0].type === "element" ? children[0] : undefined;
}

function standaloneCodeReference(node?: Element): CodeReferenceCandidate | null {
  const inner = soleChildElement(node);
  const reference = inner?.tagName === "p" ? soleChildElement(inner) : inner;
  if (reference?.tagName === "a" && typeof reference.properties.href === "string") {
    const candidate = codeReferenceFromHref(reference.properties.href);
    if (!candidate) return null;
    const label = reference.children.map(child => child.type === "text" ? child.value : "").join("").trim();
    return label && !codeReferenceFromHref(label) ? { ...candidate, label } : candidate;
  }
  if (reference?.tagName === "code" && reference.children.length === 1 && reference.children[0].type === "text") {
    return codeReferenceFromText(reference.children[0].value);
  }
  return null;
}

function OpenCodeReference({ candidate, onOpenCodeFile, children, className, appearance }: {
  candidate: CodeReferenceCandidate;
  onOpenCodeFile: NonNullable<MarkdownMessageProps["onOpenCodeFile"]>;
  children?: ReactNode;
  className?: string;
  appearance?: "card" | "row";
}) {
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const open = async (event?: MouseEvent<HTMLElement>) => {
    // Do not turn a drag selection into an accidental request to open the file.
    if (status === "loading" || (event && window.getSelection()?.isCollapsed === false)) return;
    setStatus("loading");
    try {
      await onOpenCodeFile(candidate.reference);
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  };

  const error = status === "error" && <span role="alert" className="mt-1 block break-words text-xs leading-5 text-rose-700">无法打开文件，请确认它仍在当前项目中。</span>;
  if (appearance) {
    const line = candidate.reference.match(/:([1-9]\d{0,8})$/)?.[1];
    const path = candidate.reference.replace(/:[1-9]\d{0,8}$/, "").replace(/\\/g, "/");
    const parts = path.split("/");
    const name = parts.pop() || path;
    const directory = `${parts.length > 3 ? "…/" : ""}${parts.slice(-3).join("/")}`;
    const row = appearance === "row";
    const details = [candidate.label, directory].filter(Boolean).join(" · ");
    return <span className="block min-w-0" data-code-file-card={name}>
      <button type="button" aria-label={`在右侧打开 ${name}${line ? `，第 ${line} 行` : ""}`} aria-busy={status === "loading"}
        title={candidate.reference} onClick={(event) => void open(event)}
        className={`group flex w-full min-w-0 items-center text-left transition hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${row ? "min-h-9 gap-2 px-3 py-1.5" : "gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2.5 hover:border-blue-300"}`}>
        {!row && <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-blue-100/75 text-blue-700"><FileCode2 size={16} aria-hidden="true" /></span>}
        {row ? <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-[13px] leading-5">
          {directory && <span className="hidden max-w-[55%] shrink truncate text-slate-500 sm:inline">{directory}/</span>}
          <span className="min-w-0 truncate font-medium text-slate-900">{name}</span>
          {candidate.label && <span className="hidden min-w-0 truncate text-[11px] text-slate-500 sm:inline">{candidate.label}</span>}
        </span> : <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold leading-5 text-slate-900">{name}</span>
          {details && <span className="block truncate text-[11px] leading-4 text-slate-600">{details}</span>}
        </span>}
        {line && <span className="shrink-0 rounded-md border border-slate-200 bg-white px-1.5 text-[11px] leading-5 text-slate-600">第 {line} 行</span>}
        {status === "loading" ? <Loader2 size={15} aria-hidden="true" className="shrink-0 animate-spin text-blue-600" /> : <PanelRightOpen size={15} aria-hidden="true" className="shrink-0 text-slate-500 group-hover:text-blue-700" />}
      </button>
      {error && <span className={row ? "block px-3 pb-2" : undefined}>{error}</span>}
    </span>;
  }
  return (
    <span role="button" tabIndex={0} onClick={(event) => void open(event)} onKeyDown={(event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void open();
      }
    }} className={`${className} cursor-pointer select-text break-all`} title="在右侧打开代码文件" aria-busy={status === "loading"}>
      {children}
      {error}
    </span>
  );
}

const CODE_FILE_PREVIEW_LIMIT = 3;

function CodeReferenceList({ items, onOpenCodeFile }: {
  items: CodeReferenceCandidate[];
  onOpenCodeFile: NonNullable<MarkdownMessageProps["onOpenCodeFile"]>;
}) {
  const [expanded, setExpanded] = useState(false);
  const extra = items.length - CODE_FILE_PREVIEW_LIMIT;
  const visible = expanded ? items : items.slice(0, CODE_FILE_PREVIEW_LIMIT);
  return <div data-code-reference-list className="my-3 min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
    <div className="flex items-center gap-2.5 bg-slate-50 px-3 py-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-blue-700"><Files size={16} aria-hidden="true" /></span>
      <span className="text-[13px] font-semibold leading-5 text-slate-900">涉及 {items.length} 个文件</span>
    </div>
    <ul role="list" className="m-0 list-none p-0">
      {visible.map((candidate, index) => <li key={`${candidate.reference}:${index}`} className="min-w-0 border-t border-slate-100 even:bg-slate-50/70">
        <OpenCodeReference appearance="row" candidate={candidate} onOpenCodeFile={onOpenCodeFile} />
      </li>)}
    </ul>
    {extra > 0 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
      className="flex w-full items-center gap-1.5 border-t border-slate-200 bg-slate-50 px-3 py-2 text-left text-[12px] font-medium leading-5 text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500">
      {expanded ? "收起文件" : `再显示 ${extra} 个文件`}
      {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
    </button>}
  </div>;
}

function codeListCandidate(node?: Element): CodeReferenceCandidate | null {
  const candidate = standaloneCodeReference(node);
  return candidate && !markdownDocumentReferenceFromText(candidate.reference) ? candidate : null;
}

export function MarkdownMessage({ reading, streaming, content, projectId, onOpenCodeFile, onOpenProjectMarkdownDocument, onOpenKnowledgeChapter, scopedKnowledgeChapters }: MarkdownMessageProps) {
  const chapterFromPath = (reference: string) => stagedKnowledgeChapter(reference) ??
    scopedKnowledgeChapters?.get(reference.replace(/\\/g, "/").replace(/^\.\//, "").replace(/:[1-9]\d{0,8}$/, ""));
  // Keep the list renderer mounted when the surrounding chat or right panel updates.
  const listRenderers = useMemo(() => {
    const renderer = (Tag: "ul" | "ol") => ({ node, ...props }: React.HTMLAttributes<HTMLElement> & { node?: Element }) => {
      if (projectId && onOpenCodeFile) {
        const entries = node?.children.flatMap(child => child.type === "element" ? [child] : []) ?? [];
        const items = entries.map(entry => entry.tagName === "li" ? codeListCandidate(entry) : null);
        if (items.length && items.every(item => item !== null)) return <CodeReferenceList items={items} onOpenCodeFile={onOpenCodeFile} />;
      }
      return <Tag className={`my-3 ml-5 space-y-1 ${Tag === "ul" ? "list-disc" : "list-decimal"}`} {...props} />;
    };
    return { ul: renderer("ul"), ol: renderer("ol") };
  }, [projectId, onOpenCodeFile]);
  const codeCard = (node?: Element) => {
    const candidate = codeListCandidate(node);
    return candidate && projectId && onOpenCodeFile ? <OpenCodeReference appearance="card" candidate={candidate} onOpenCodeFile={onOpenCodeFile} /> : null;
  };
  return (
    <ReadingStream.Provider value={reading && streaming ? content : null}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkAgentFileReferences]}
      urlTransform={(url) => {
        if (projectId && (localZipReference(url) || packageDownloadFromHref(url, projectId))) return url;
        const documentReference = documentDownloadReference(url, projectId);
        if (documentReference) return `aiagent://code-file?path=${encodeURIComponent(documentReference)}`;
        const candidate = codeReferenceFromHref(url);
        return candidate ? `aiagent://code-file?path=${encodeURIComponent(candidate.reference)}` : defaultUrlTransform(url);
      }}
      components={{
        h1: (props) => <h1 className="mb-3 mt-5 text-2xl font-semibold leading-tight" {...domProps(props)} />,
        h2: ({ children, ...props }) => <h2 className={`mb-3 mt-5 text-xl font-semibold leading-tight ${fileListHeadingClass(children)}`} {...domProps(props)}>{children}</h2>,
        h3: ({ children, ...props }) => <h3 className={`mb-2 mt-4 text-lg font-semibold leading-tight ${fileListHeadingClass(children)}`} {...domProps(props)}>{children}</h3>,
        h4: (props) => <h4 className="mb-2 mt-4 text-base font-semibold leading-tight" {...domProps(props)} />,
        p: ({ node, children, ...props }) => <p className="my-3 min-w-0 leading-7" {...props}>{codeCard(node) ?? children}</p>,
        ...listRenderers,
        li: ({ node, children, ...props }) => {
          const card = codeCard(node);
          return <li className={card ? "min-w-0 list-none" : "pl-1 leading-7"} {...props}>{card ?? children}</li>;
        },
        blockquote: (props) => (
          <blockquote className="my-4 border-l-4 border-zinc-300 pl-4 text-zinc-700" {...domProps(props)} />
        ),
        hr: () => <div className="my-5 h-px bg-zinc-200" />,
        table: (props) => (
          <div className="my-4 overflow-x-auto rounded-lg border border-zinc-200">
            <table className="min-w-full border-collapse text-left text-[13px]" {...domProps(props)} />
          </div>
        ),
        thead: (props) => <thead className="bg-zinc-100" {...domProps(props)} />,
        th: (props) => <th className="border-b border-zinc-200 px-3 py-2 font-semibold" {...domProps(props)} />,
        td: (props) => <td className="border-b border-zinc-100 px-3 py-2 align-top" {...domProps(props)} />,
        code: ({ className, children, ...props }) => {
          const codeText = readChildrenText(children).trim();
          const zip = !className ? localZipReference(codeText) : null;
          if (zip && projectId) return <ChatPackageDownload key={`${projectId}:${zip}`} projectId={projectId} reference={zip} name={zip.replace(/\\/g, "/").split("/").at(-1)!}/>;
          const chapter = !className ? chapterFromPath(normalizeCodeLocation(codeText)) : null;
          if (chapter && onOpenKnowledgeChapter) return <ChatDocumentCard key={codeText} chapter={chapter} onOpen={onOpenKnowledgeChapter} />;
          const sourceReference = !className ? codeReferenceFromText(codeText) : null;
          const markdownDocumentReference = !className ? markdownDocumentReferenceFromText(codeText) : null;
          const code = <code className={`${className ?? ""} rounded bg-zinc-100 px-1 py-0.5 font-mono text-[0.92em]`} {...domProps(props)}>{children}</code>;
          if (markdownDocumentReference && projectId && onOpenProjectMarkdownDocument) {
            return <ChatDocumentCard key={`${projectId}:${markdownDocumentReference}`} reference={markdownDocumentReference} projectId={projectId} onOpen={onOpenProjectMarkdownDocument}/>;
          }
          if (markdownDocumentReference && onOpenProjectMarkdownDocument) {
            return <button type="button" onClick={() => onOpenProjectMarkdownDocument(markdownDocumentReference)} className="cursor-pointer text-left text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900" title="在右侧项目文档中打开">{code}</button>;
          }
          return sourceReference && projectId && onOpenCodeFile
            ? <OpenCodeReference candidate={sourceReference} onOpenCodeFile={onOpenCodeFile} className="text-left text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900">{code}</OpenCodeReference>
            : code;
        },
        pre: reading ? ReadingPre : MarkdownPre,
        a: ({ href, children, ...props }) => {
          const runtimeTest = runtimeTestFromHref(href, projectId);
          if (runtimeTest) return <a href={runtimeTest} target="_blank" rel="noopener noreferrer" className="my-2 inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 font-semibold text-emerald-800 hover:bg-emerald-100">↗ 在新窗口测试功能</a>;
          const packageDownload = packageDownloadFromHref(href, projectId);
          if (packageDownload && projectId) return <ChatPackageDownload key={`${projectId}:${href}`} projectId={projectId} href={packageDownload.href} name={packageDownload.name}/>;
          const zip = localZipReference(href);
          if (zip && projectId) return <ChatPackageDownload key={`${projectId}:${zip}`} projectId={projectId} reference={zip} name={zip.replace(/\\/g, "/").split("/").at(-1)!}/>;
          // Only local references become cards; external links retain their original destination.
          const linkText = readChildrenText(children).trim();
          const sourceReference = codeReferenceFromHref(href) ?? (!href ? codeReferenceFromText(linkText) : null);
          const chapter = knowledgeChapterFromHref(href) ?? (sourceReference ? chapterFromPath(sourceReference.reference) : null);
          if (chapter) return onOpenKnowledgeChapter ?
            <ChatDocumentCard key={href || sourceReference?.reference} chapter={chapter} onOpen={onOpenKnowledgeChapter} /> : <span>{children}</span>;
          const markdownDocumentReference = codeReferenceFromHref(href) ? markdownDocumentReferenceFromText(sourceReference?.reference ?? "") : null;
          if (markdownDocumentReference && projectId && onOpenProjectMarkdownDocument) {
            return <ChatDocumentCard key={`${projectId}:${markdownDocumentReference}`} reference={markdownDocumentReference} projectId={projectId} onOpen={onOpenProjectMarkdownDocument}/>;
          }
          if (markdownDocumentReference && onOpenProjectMarkdownDocument) {
            return <button type="button" onClick={() => onOpenProjectMarkdownDocument(markdownDocumentReference)} className="text-blue-600 underline underline-offset-2 hover:text-blue-700" title="在右侧项目文档中打开">{children}</button>;
          }
          if (sourceReference && projectId && onOpenCodeFile) {
            return <OpenCodeReference candidate={sourceReference} onOpenCodeFile={onOpenCodeFile} className="text-blue-600 underline underline-offset-2 hover:text-blue-700">{children}</OpenCodeReference>;
          }
          return <a className="break-all text-blue-600 underline underline-offset-2 hover:text-blue-700" target="_blank" rel="noreferrer" href={href} {...domProps(props)}>{children}</a>;
        },
      }}
    >
      {content}
    </ReactMarkdown>
    </ReadingStream.Provider>
  );
}
