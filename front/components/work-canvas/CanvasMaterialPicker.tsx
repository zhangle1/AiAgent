import { useEffect, useState } from "react";
import { canvasNoteKinds } from "@/components/work-canvas/CanvasNoteComposer";
import { listCodeChangeSets } from "@/lib/code-delivery-api";
import { getProjectMarkdownDocuments } from "@/lib/code-repository-api";
import type { CodeProject } from "@/lib/code-repository-types";
import { listProjectTasks } from "@/lib/project-task-api";
import { getSession, type SessionSummary } from "@/lib/session-api";
import { getFrozenCanvasMaterial, listCanvasMaterialVersion, listCanvasNotes, previewCanvasMaterial } from "@/lib/work-canvas-api";
import type { CanvasMaterialKind, CanvasMaterialReference, CanvasMaterialSnapshot, CollaborationRun } from "@/lib/work-canvas-types";

const MaxMaterials = 8;
const labels: Record<CanvasMaterialKind, string> = { task: "项目任务", message: "会话片段", document: "项目资料库", change_set: "代码变更", note: "协作记录" };
type Candidate = { title: string; source: string; reference: CanvasMaterialReference };

export function materialKey(reference: CanvasMaterialReference) {
  return JSON.stringify([reference.kind, reference.project_id ?? null, reference.id ?? null, reference.repository_name ?? null, reference.path ?? null]);
}

export function CanvasMaterialList({ items, projects, onRemove, run }: {
  items: CanvasMaterialSnapshot[]; projects: CodeProject[]; onRemove?: (key: string) => void; run?: { canvasId: string; runId: string };
}) {
  if (!items.length) return null;
  return <ul aria-label="运行资料快照" className="space-y-2">
    {items.map(item => {
      const key = materialKey(item.reference);
      const projectName = projects.find(project => project.id === item.reference.project_id)?.display_name;
      return <li key={key} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 break-words font-medium text-slate-800">{item.title}
            <span className="ml-2 font-normal text-slate-500">{projectName && `${projectName} · `}{item.source}</span>
          </p>
          {onRemove && <button type="button" onClick={() => onRemove(key)} aria-label={`移除 ${item.title}`}
            className="shrink-0 text-slate-600 hover:text-rose-700">移除</button>}
        </div>
        <MaterialExcerpt item={item} canvasId={run?.canvasId} runId={run?.runId} />
      </li>;
    })}
  </ul>;
}

function MaterialExcerpt({ item, canvasId, runId }: { item: CanvasMaterialSnapshot; canvasId?: string; runId?: string }) {
  const [expanded, setExpanded] = useState(false);
  const [excerpt, setExcerpt] = useState<{ version: string; text?: string; error?: string }>();
  const version = item.reference.snapshot_sha256;
  const fetchFrozen = Boolean(runId && !item.text);
  useEffect(() => {
    if (!expanded || !fetchFrozen || !canvasId || !runId || !version) return;
    const request = new AbortController();
    void getFrozenCanvasMaterial(canvasId, runId, version, request.signal)
      .then(snapshot => { if (!request.signal.aborted) setExcerpt({ version, text: snapshot.text }); })
      .catch(error => { if (!request.signal.aborted) setExcerpt({ version, error: error instanceof Error ? error.message : "无法读取快照。" }); });
    return () => request.abort();
  }, [canvasId, expanded, fetchFrozen, runId, version]);
  const visible = excerpt?.version === version ? excerpt : undefined;
  const text = fetchFrozen ? visible?.text : item.text;
  return <details className="mt-1 text-slate-600" onToggle={event => {
    setExpanded(event.currentTarget.open);
    if (!event.currentTarget.open) setExcerpt(undefined);
  }}>
    <summary className="cursor-pointer">查看快照 <code>{version?.slice(0, 10)}</code>{item.truncated && " · 摘录"}</summary>
    {visible?.error && <p role="alert" className="mt-1 text-rose-700">{visible.error}</p>}
    {expanded && text === undefined && !visible?.error && <p role="status" className="mt-1">正在读取快照…</p>}
    {text !== undefined && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2">{text || "此资料的文本为空。"}</pre>}
  </details>;
}

export function CanvasRunMaterials({ canvasId, run, projects, pinnedVersion }: {
  canvasId: string; run: CollaborationRun; projects: CodeProject[]; pinnedVersion?: number;
}) {
  const current = run.materials_version ?? 1;
  const [selected, setSelected] = useState<number>();
  const [loaded, setLoaded] = useState<{ version: number; materials?: CanvasMaterialSnapshot[]; error?: string }>();
  const version = pinnedVersion ?? selected ?? current;
  const runId = run.id;
  useEffect(() => {
    if (version === current) return;
    const request = new AbortController();
    void listCanvasMaterialVersion(canvasId, runId, version, request.signal)
      .then(({ materials }) => { if (!request.signal.aborted) setLoaded({ version, materials }); })
      .catch(error => {
        if (!request.signal.aborted) setLoaded({ version, error: error instanceof Error ? error.message : "无法读取这个资料版本。" });
      });
    return () => request.abort();
  }, [canvasId, runId, current, version]);

  if (current === 1 && !run.materials?.length) return null;
  const historical = loaded?.version === version ? loaded : undefined;
  const items = version === current ? run.materials ?? [] : historical?.materials;
  return <section aria-label="已批准的运行资料" className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm font-medium">运行资料{pinnedVersion && ` v${pinnedVersion}`}{items && ` · ${items.length}`}</p>
      {!pinnedVersion && current > 1 && <label className="flex items-center gap-2 text-xs text-slate-600">查看资料版本
        <select value={version} onChange={event => {
          const value = Number(event.target.value);
          setLoaded(undefined);
          setSelected(value === current ? undefined : value);
        }} className="rounded-md border border-slate-200 bg-white px-2 py-1.5">
          {Array.from({ length: current }, (_, index) => current - index).map(value => <option key={value} value={value}>
            v{value}{value === current && "（当前）"}
          </option>)}
        </select>
      </label>}
    </div>
    {historical?.error ? <p role="alert" className="text-xs text-rose-700">{historical.error}</p>
      : !items ? <p role="status" className="text-xs text-slate-600">正在读取资料版本…</p>
      : !items.length ? <p className="text-xs text-slate-600">此版本没有引用资料。</p>
      : <CanvasMaterialList items={items} projects={projects} run={{ canvasId, runId }} />}
  </section>;
}

export function CanvasMaterialPicker({ canvasId, projects, sessions, initialProjectId, items, onItems, onDone, run }: {
  canvasId: string;
  projects: CodeProject[];
  sessions: SessionSummary[];
  initialProjectId?: number | null;
  items: CanvasMaterialSnapshot[];
  onItems: (items: CanvasMaterialSnapshot[]) => void;
  onDone?: () => void;
  run?: { canvasId: string; runId: string };
}) {
  const [kind, setKind] = useState<CanvasMaterialKind>(projects.length ? "task" : "message");
  const [projectId, setProjectId] = useState<number | undefined>(initialProjectId ?? projects[0]?.id);
  const [sessionId, setSessionId] = useState("");
  const [search, setSearch] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [selected, setSelected] = useState<CanvasMaterialReference | null>(null);
  const [preview, setPreview] = useState<CanvasMaterialSnapshot>();
  const [previewError, setPreviewError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setCandidates([]);
    setLoading(true);
    setSourceError("");
    void loadCandidates(canvasId, kind, projectId, sessionId).then(list => { if (active) setCandidates(list); })
      .catch(error => { if (active) setSourceError(error instanceof Error ? error.message : "无法读取资料来源。"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canvasId, kind, projectId, revision, sessionId]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void previewCanvasMaterial(canvasId, selected, controller.signal)
      .then(snapshot => { if (!controller.signal.aborted) setPreview(snapshot); })
      .catch(error => { if (!controller.signal.aborted) setPreviewError(error instanceof Error ? error.message : "无法预览所选资料。"); });
    return () => controller.abort();
  }, [canvasId, revision, selected]);

  function clearPreview() {
    setSelected(null);
    setPreview(undefined);
    setPreviewError("");
  }

  function add(snapshot: CanvasMaterialSnapshot) {
    const key = materialKey(snapshot.reference);
    const existing = items.find(item => materialKey(item.reference) === key);
    if (!existing && items.length >= MaxMaterials) return;
    onItems(existing ? items.map(item => materialKey(item.reference) === key ? snapshot : item) : [...items, snapshot]);
    clearPreview();
  }

  const query = search.trim().toLocaleLowerCase();
  const visible = candidates.filter(item => `${item.title} ${item.source}`.toLocaleLowerCase().includes(query));
  const availableSessions = sessions.slice().sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const canReplace = preview && items.some(item => materialKey(item.reference) === materialKey(preview.reference));
  return <div className="space-y-4">
    <div role="group" aria-label="资料类型" className="flex flex-wrap gap-1 rounded-lg border border-slate-200 p-1">
      {Object.entries(labels).map(([value, title]) => <button key={value} type="button" aria-pressed={kind === value}
        onClick={() => { setKind(value as CanvasMaterialKind); setSearch(""); clearPreview(); }}
        className="rounded-md px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-700">{title}</button>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {kind === "message" ? <select aria-label="选择来源会话" value={sessionId} onChange={event => { setSessionId(event.target.value); clearPreview(); }}
        className="max-w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-sm">
        <option value="">选择来源会话</option>
        {availableSessions.map(session => <option key={session.id} value={session.id}>{session.title} · {session.project_name || "无项目"}</option>)}
      </select> : <select aria-label="选择来源项目" value={projectId ?? ""} onChange={event => { setProjectId(Number(event.target.value) || undefined); clearPreview(); }}
        className="max-w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-sm">
        <option value="">{kind === "note" ? "本画布所有记录" : "选择来源项目"}</option>
        {projects.map(project => <option key={project.id} value={project.id}>{project.display_name}</option>)}
      </select>}
      <input aria-label="搜索运行资料" value={search} onChange={event => setSearch(event.target.value)}
        placeholder="搜索名称或内容" className="min-w-[9rem] flex-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-sm" />
    </div>
    {sourceError && <p role="alert" className="text-sm text-rose-700">{sourceError} <button type="button" className="underline" onClick={() => setRevision(value => value + 1)}>重试</button></p>}
    {!sourceError && (loading ? <p role="status" className="text-sm text-slate-600">正在读取资料…</p> : visible.length > 0
      ? <ul aria-label="可选择的资料" className="max-h-44 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200">
        {visible.map(item => <li key={materialKey(item.reference)}>
          <button type="button" onClick={() => { clearPreview(); setSelected({ ...item.reference }); }}
            className="block w-full px-3 py-2 text-left text-xs hover:bg-blue-50">
            <span className="block break-words font-medium text-slate-800">{item.title}</span>
            <span className="mt-0.5 block break-words text-slate-500">{item.source}</span>
          </button>
        </li>)}
      </ul> : <p className="text-sm text-slate-600">{kind === "message" && !sessionId ? "选择一条会话查看消息。" : "没有匹配的资料。"}</p>)}
    {selected && <section aria-label="资料预览" className="space-y-2 rounded-lg bg-slate-50 p-3">
      {previewError ? <p role="alert" className="text-sm text-rose-700">{previewError}</p> : !preview
        ? <p role="status" className="text-sm text-slate-600">正在生成快照…</p> : <>
          <p className="text-sm font-medium">{preview.title}</p>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded border border-slate-200 bg-white p-2 text-xs">{preview.text}</pre>
          {preview.truncated && <p className="text-xs text-slate-600">此快照收录前部摘录。</p>}
          <button type="button" onClick={() => add(preview)} disabled={items.length >= MaxMaterials && !canReplace}
            className="secondary-button">{canReplace ? "更新已选快照" : "添加快照"}</button>
        </>}
    </section>}
    <div className="space-y-2">
      <p className="text-xs text-slate-600">已选 {items.length} / {MaxMaterials}</p>
      <CanvasMaterialList items={items} projects={projects} run={run} onRemove={key => onItems(items.filter(item => materialKey(item.reference) !== key))} />
    </div>
    {onDone && <div className="flex justify-end"><button type="button" onClick={onDone} className="primary-button">完成选择</button></div>}
  </div>;
}

async function loadCandidates(canvasId: string, kind: CanvasMaterialKind, projectId?: number, sessionId?: string): Promise<Candidate[]> {
  if (kind === "note") return (await listCanvasNotes(canvasId, projectId)).map(note => ({
    reference: { kind, id: note.id, project_id: note.project_id }, title: `${canvasNoteKinds[note.kind]} · ${note.node_title}`,
    source: `#${note.sequence} · ${note.author} · ${note.excerpt}`,
  }));
  if (kind === "message") {
    if (!sessionId) return [];
    const session = await getSession(sessionId);
    return session.messages.slice(-100).reverse().filter(message => message.role === "user" || message.role === "assistant").map(message => ({
      reference: { kind, id: String(message.id), project_id: session.project_id }, title: message.role === "user" ? "用户消息" : "Agent 回复",
      source: message.content.slice(0, 180) || "空消息",
    }));
  }
  if (!projectId) return [];
  if (kind === "task") return (await listProjectTasks(projectId)).map(task => ({
    reference: { kind, id: String(task.id), project_id: projectId }, title: task.title, source: task.work_item_id || `项目任务 #${task.id}`,
  }));
  if (kind === "document") return (await getProjectMarkdownDocuments(projectId))
    .filter(item => item.source === "upload" || [".md", ".markdown", ".txt", ".text"].includes(item.extension.toLowerCase()))
    .map(item => ({
      reference: { kind, project_id: projectId, repository_name: item.repository_name, path: item.path },
      title: item.name, source: item.directory_path ?? (item.source === "upload" ? "项目上传资料" : `${item.repository_name}/${item.path}`),
    }));
  return (await listCodeChangeSets(projectId)).filter(set => set.repositories.some(repo => repo.snapshot_sha256)).map(set => ({
    reference: { kind, id: String(set.id), project_id: projectId }, title: set.title || "代码变更集",
    source: `变更集 #${set.id} · ${set.repositories.map(repo => repo.display_name || repo.repository_name).filter(Boolean).join("、")}`,
  }));
}
