import { useEffect } from "react";
import { canvasProviderIssue, useCanvasProviderStatus } from "@/components/work-canvas/CanvasProviderStatus";
import type { CodeProject } from "@/lib/code-repository-types";
import type { NodeExecutionAgent } from "@/lib/work-canvas-types";

export type CanvasExecutionAssignment = { agent: NodeExecutionAgent; repositoryId?: number };
export const canvasAgentLabels = { codex: "Codex", default: "普通模型", "deepseek-harness": "DeepSeek Harness", codebuddy: "CodeBuddy" };

export function CanvasExecutionFields({ label, project, assignment, onChange, disabled }: {
  label: string;
  project?: CodeProject;
  assignment: CanvasExecutionAssignment;
  onChange: (assignment: CanvasExecutionAssignment) => void;
  disabled?: boolean;
}) {
  const { checks, check } = useCanvasProviderStatus();
  const hasProject = Boolean(project);
  useEffect(() => {
    check("codex");
    if (hasProject) check("deepseek-harness");
  }, [check, hasProject]);
  const issue = canvasProviderIssue(checks, assignment.agent, hasProject);
  const codexUnavailable = checks.codex?.environment?.chat_supported === false;
  const deepSeekReady = hasProject && checks["deepseek-harness"]?.environment?.chat_supported;

  return <div className="flex flex-wrap gap-2 text-xs">
    <select aria-label={`${label} Agent`} value={assignment.agent} disabled={disabled}
      onChange={event => onChange({ agent: event.target.value as NodeExecutionAgent })} className="max-w-full rounded-md border border-slate-200 px-2 py-1.5">
      <option value="codex" disabled={codexUnavailable}>Codex{codexUnavailable && "（不可用）"}</option>
      <option value="default">普通模型</option>
      <option value="deepseek-harness" disabled={!deepSeekReady}>DeepSeek Harness{!deepSeekReady && "（不可用）"}</option>
    </select>
    {assignment.agent === "codex" && !!project?.repositories.length && <select aria-label={`${label}执行范围`} value={assignment.repositoryId ?? ""} disabled={disabled}
      onChange={event => onChange({ agent: assignment.agent, repositoryId: Number(event.target.value) || undefined })}
      className="max-w-full rounded-md border border-slate-200 px-2 py-1.5">
      <option value="">只读</option>
      {project.repositories.map(repo => <option key={repo.id} value={repo.id}>隔离修改 · {repo.display_name || repo.name}</option>)}
    </select>}
    {assignment.agent === "codex" && !project?.repositories.length && <span className="self-center text-slate-600">只读</span>}
    {issue && <p className="basis-full text-slate-600">{issue}</p>}
  </div>;
}
