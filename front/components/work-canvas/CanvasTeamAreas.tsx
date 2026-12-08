import { useRef, useState } from "react";
import { ChevronRight, FileText, Folder, Plus, Search, Users } from "lucide-react";
import { MarkdownDocumentPreview } from "@/components/MarkdownDocumentPreview";
import { collaborationAgentLabel, collaborationTaskExecuting, collaborationTaskLabel } from "@/components/work-canvas/CanvasCollaboration";
import { CanvasDeliverableList } from "@/components/work-canvas/CanvasTaskDeliverables";
import { CanvasCollaborationWriteArtifact } from "@/components/work-canvas/CanvasCollaborationWriteArtifact";
import { appendCanvasAreaNote } from "@/lib/work-canvas-api";
import type { CanvasAreaNote, CollaborationRun, CollaborationTask } from "@/lib/work-canvas-types";

const defaultFile = "notes.md";

export function CanvasTeamAreas({ canvasId, run, previousTeam, lead, selectedNode, onLead, onReviewLead, onTask, onChange }: {
  canvasId: string; run: CollaborationRun; previousTeam?: CollaborationRun; lead?: CollaborationTask; selectedNode: string | null;
  onLead: () => void; onReviewLead: () => void; onTask: (task: CollaborationTask, source: CollaborationRun) => void; onChange: (run: CollaborationRun) => void;
}) {
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const areaRun = run.scope === "lead" ? previousTeam : run;
  const areas = new Map<string | null, CollaborationTask[]>();
  for (const task of areaRun?.tasks ?? []) {
    const name = task.area ?? null;
    const tasks = areas.get(name) ?? [];
    tasks.push(task);
    areas.set(name, tasks);
  }

  return <section aria-label="协作区域画布" className="min-h-0 flex-1 overflow-auto bg-slate-50 p-3 sm:p-5"
    style={{ backgroundImage: "radial-gradient(#cbd5e1 0.8px, transparent 0.8px)", backgroundSize: "16px 16px" }}>
    <div className="mx-auto grid max-w-[1320px] gap-4">
      {run.scope !== "node" && <div className="rounded-xl border border-indigo-200 bg-white">
        <button type="button" onClick={onLead} className="flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-indigo-50">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-indigo-50 text-indigo-700"><Users size={18} /></span>
          <span className="min-w-0 flex-1">
            <strong className="block truncate text-sm text-slate-900">{lead?.title ?? "团队分工"}</strong>
            <span className="block text-xs text-indigo-800">{lead ? "Lead · " + collaborationTaskLabel(lead) : "手动分工"}</span>
          </span>
          <ChevronRight className="shrink-0 text-indigo-700" size={16} />
        </button>
        {run.scope === "lead" && <div className="border-t border-slate-100 px-3 py-2 text-xs text-slate-600">
          {lead?.error ? <p className="break-words text-rose-700">{lead.error}</p> : lead?.status === "completed"
            ? <button type="button" onClick={onReviewLead} className="font-medium text-blue-700 hover:underline">核对分工和区域权限</button>
            : <p>分工获批后，区域及任务会显示在画布上。</p>}
        </div>}
      </div>}

      {areaRun && areaRun.id !== run.id && <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-1">
        <h2 className="text-sm font-semibold text-slate-900">上次协作区域</h2><p className="break-words text-xs text-slate-600">{areaRun.goal}</p>
      </div>}
      {areaRun && areas.size > 0 && <div className="grid items-start gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))" }}>
        {Array.from(areas, ([area, tasks]) => {
          const label = area ?? "未分区任务";
          const running = tasks.filter(collaborationTaskExecuting).length;
          const pending = tasks.filter(task => task.status === "pending").length;
          const notes = (areaRun.area_notes ?? []).filter(note => note.area === area);
          return <section key={area ?? ""} aria-label={label} className="min-w-0 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100 px-3 py-2.5">
              <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-semibold text-slate-900">
                <Folder className="shrink-0 text-indigo-700" size={16} />{label}
              </h2>
              <p className="text-xs tabular-nums text-slate-600">待机 {pending} · 运行 {running} · 结束 {tasks.length - pending - running}</p>
            </header>
            <ul aria-label={label + "的任务"} className="grid gap-2 p-2.5">
              {tasks.map(task => {
                const key = task.node_id + ":" + task.attempt;
                const isRunning = collaborationTaskExecuting(task);
                const finished = task.status !== "pending" && !isRunning;
                const unread = finished && !seen.has(key) && selectedNode !== task.node_id;
                const taskNotes = notes.filter(note => note.source_node_id === task.node_id);
                const files = new Set(taskNotes.map(note => note.file ?? defaultFile)).size;
                const separateReports = !taskNotes.some(note => note.is_deliverable && note.source_attempt === task.attempt) ? task.deliverables : null;
                const diff = task.write_artifact;
                return <li key={task.node_id} className="min-w-0">
                  <button type="button" aria-pressed={selectedNode === task.node_id} onClick={() => {
                    if (finished) setSeen(current => new Set(current).add(key));
                    onTask(task, areaRun);
                  }} className="block w-full rounded-lg border border-slate-200 px-2.5 py-2 text-left hover:border-blue-300 aria-pressed:border-blue-500 aria-pressed:bg-blue-50">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                      <span aria-hidden="true" className={"h-2 w-2 shrink-0 rounded-full " + (isRunning
                        ? "animate-pulse bg-blue-500 motion-reduce:animate-none" : unread ? "bg-violet-500" : task.status === "completed" ? "bg-emerald-500"
                          : task.status === "failed" || task.status === "uncertain" ? "bg-amber-500" : "bg-slate-400")} />
                      {collaborationTaskLabel(task)}{unread && " · 待查看"}<ChevronRight className="ml-auto shrink-0" size={14} />
                    </span>
                    <strong className="my-1 block break-words text-sm text-slate-900">{task.title}</strong>
                    <span className="block text-xs text-slate-600">{collaborationAgentLabel(task.agent)}{files > 0 && " · " + files + " 个文件"}</span>
                  </button>
                  {(Boolean(separateReports?.length) || Boolean(diff?.files.length)) && <div className="space-y-1 rounded-b-lg border-x border-b border-slate-200 px-2.5 py-2 text-xs text-slate-700">
                    <p className="font-medium text-slate-800">Agent 产出</p>
                    <CanvasDeliverableList source={{ canvasId, runId: areaRun.id, nodeId: task.node_id, attempt: task.attempt }}
                      deliverables={separateReports} />
                    {diff && diff.files.length > 0 && <CanvasCollaborationWriteArtifact key={diff.snapshot_sha256}
                      canvasId={canvasId} runId={areaRun.id} nodeId={task.node_id} artifact={diff} accepted={areaRun.status === "accepted"} />}
                  </div>}
                </li>;
              })}
            </ul>
            {area != null && <AreaFiles canvasId={canvasId} run={areaRun} area={area} tasks={tasks} notes={notes} onChange={onChange} />}
          </section>;
        })}
      </div>}
    </div>
  </section>;
}

function AreaFiles({ canvasId, run, area, tasks, notes, onChange }: {
  canvasId: string; run: CollaborationRun; area: string; tasks: CollaborationTask[]; notes: CanvasAreaNote[]; onChange: (run: CollaborationRun) => void;
}) {
  const [query, setQuery] = useState("");
  const [taskFilter, setTaskFilter] = useState("");
  const [open, setOpen] = useState(false);
  const [targetTask, setTargetTask] = useState("");
  const [file, setFile] = useState(defaultFile);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const attempted = useRef<{ task: string; file: string; text: string; id: string } | null>(null);
  const taskTitles = new Map(tasks.map(task => [task.node_id, task.title]));
  const files = new Map<string, { task: string; name: string; entries: CanvasAreaNote[] }>();
  for (const note of notes) {
    const name = note.file ?? defaultFile;
    const task = note.source_node_id ?? "";
    const key = task + "/" + name;
    const entry = files.get(key) ?? { task, name, entries: [] };
    entry.entries.push(note);
    files.set(key, entry);
  }
  const keyword = query.trim().toLowerCase();
  const visibleFiles = Array.from(files).filter(([, { task, name, entries }]) =>
    (!taskFilter || (taskFilter === "shared" ? !task : task === taskFilter)) &&
    (!keyword || name.includes(keyword) || entries.some(entry => entry.text.toLowerCase().includes(keyword))));
  const canAppend = run.status === "running" || run.status === "paused";

  async function save() {
    const body = text.trim();
    const filename = file.trim().toLowerCase();
    if (!body || !filename || saving || !canAppend) return;
    if (attempted.current?.text !== body || attempted.current.file !== filename || attempted.current.task !== targetTask) {
      attempted.current = { file: filename, text: body, task: targetTask,
        id: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("") };
    }
    setSaving(true);
    setError("");
    try {
      onChange(await appendCanvasAreaNote(canvasId, run.id, { command_id: attempted.current.id, area, file: filename, text: body, task_id: targetTask || undefined }));
      setText("");
      setOpen(false);
      attempted.current = null;
    } catch (value) {
      setError(value instanceof Error ? value.message : "追加区域文件失败。");
    } finally {
      setSaving(false);
    }
  }

  return <div className="space-y-2 border-t border-slate-200 p-3 text-xs text-slate-700">
    <div className="flex items-center justify-between gap-2">
      <span className="font-medium">产出与资料 · {files.size}</span>
      {canAppend && <button type="button" aria-expanded={open} onClick={() => {
        if (!open) setTargetTask(taskFilter === "shared" ? "" : taskFilter);
        setOpen(value => !value);
      }} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-blue-700 hover:bg-blue-50">
        <Plus size={13} />{open ? "收起" : "追加文件"}
      </button>}
    </div>
    {files.size > 0 && <div className="grid gap-2">
      <select aria-label={area + "的文件所属任务"} value={taskFilter} onChange={event => setTaskFilter(event.target.value)}
        className="max-w-full rounded border border-slate-200 bg-white px-2 py-1.5">
        <option value="">所有任务和区域公共文件</option><option value="shared">区域公共文件</option>
        {tasks.map(task => <option key={task.node_id} value={task.node_id}>{task.title}</option>)}
      </select>
      <label className="flex items-center gap-1.5 rounded border border-slate-200 px-2 py-1.5">
        <Search size={13} className="shrink-0 text-slate-500" />
        <input type="search" aria-label={area + "区域搜索文件"} placeholder="搜索文件或正文" value={query}
          onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent outline-none focus-visible:text-slate-950" />
      </label>
    </div>}
    {files.size === 0 && <p className="text-slate-500">暂无 Markdown 文件</p>}
    {files.size > 0 && visibleFiles.length === 0 && <p className="text-slate-500">没有匹配的文件</p>}
    {visibleFiles.map(([key, { task, name, entries }]) => <details key={key} className="rounded border border-slate-200">
      <summary className="cursor-pointer break-words px-2 py-1.5">
        <FileText aria-hidden="true" size={13} className="mx-1 inline-block text-blue-600" />{name}
        <span className="ml-2 text-slate-500">{taskTitles.get(task) ?? "区域公共文件"}</span>
        {entries.some(note => note.is_deliverable) && <span className="ml-2 rounded bg-indigo-50 px-1 text-indigo-700">Agent 交付</span>}
      </summary>
      <ol className="max-h-64 space-y-2 overflow-auto border-t border-slate-200 px-2 py-2">
        {entries.map(note => <li key={note.id} className="border-b border-slate-100 pb-2 last:border-0 last:pb-0">
          <p className="mb-1 font-medium">v{note.version} · {note.author}{note.source_attempt != null && " · 第 " + note.source_attempt + " 次尝试"}</p>
          <MarkdownDocumentPreview content={note.text} staticPreview />
        </li>)}
      </ol>
      {canAppend && <button type="button" onClick={() => { setTargetTask(task); setFile(name); setOpen(true); }}
        className="px-2 pb-2 text-blue-700 hover:underline">追加到 {name}</button>}
    </details>)}
    {open && canAppend && <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-2">
      <select aria-label={area + "的追加目标"} value={targetTask} disabled={saving} onChange={event => setTargetTask(event.target.value)}
        className="block w-full rounded border border-slate-200 bg-white p-2">
        <option value="">区域公共文件</option>
        {tasks.map(task => <option key={task.node_id} value={task.node_id}>{task.title}</option>)}
      </select>
      <input aria-label={area + "的 Markdown 文件名"} maxLength={80} value={file} disabled={saving}
        onChange={event => setFile(event.target.value)} placeholder="findings.md" className="block w-full rounded border border-slate-200 p-2" />
      <textarea aria-label={area + "的区域资料"} maxLength={1600} rows={3} value={text} disabled={saving} onChange={event => setText(event.target.value)}
        placeholder="追加 Markdown 正文" className="block w-full resize-y rounded border border-slate-200 p-2" />
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      <button type="submit" disabled={saving || !file.trim() || !text.trim()} className="primary-button !px-2 !py-1">{saving ? "写入中…" : "追加到文件"}</button>
    </form>}
  </div>;
}
