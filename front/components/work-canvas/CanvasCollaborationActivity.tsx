import { useEffect, useRef, useState } from "react";
import { CanvasNoteComposer, canvasNoteKinds } from "@/components/work-canvas/CanvasNoteComposer";
import { listCollaborationEvents } from "@/lib/work-canvas-api";
import type { CollaborationEvent, CollaborationRun } from "@/lib/work-canvas-types";

const labels: Record<string, string> = {
  area_note_added: "协作区域追加资料",
  run_approved: "运行已批准",
  run_paused: "暂停派单",
  run_resumed: "继续派单",
  run_rescheduled: "运行重新排队",
  run_stop_requested: "已请求停止运行",
  run_stopped: "运行已停止",
  run_completed: "运行已完成",
  run_failed: "运行失败",
  run_uncertain: "运行结果待核对",
  run_accepted: "确认验收",
  run_announcement_published: "发布团队公告",
  run_goal_revised: "修订运行目标",
  run_materials_revised: "修订运行资料",
  task_claimed: "任务已领取",
  task_delivery_accepted: "会话已接收",
  task_preparing: "正在准备会话",
  task_provider_waiting: "等待 Agent 执行名额",
  task_started: "已发起 Agent 执行",
  task_completed: "任务已完成",
  task_artifact_captured: "已记录隔离副本的变更",
  task_failed: "任务失败",
  task_uncertain: "任务结果待核对",
  task_stop_requested: "已请求停止任务",
  task_stopped: "任务已停止",
  task_retried: "任务已重新排队",
  task_reassigned: "任务已改派",
  task_dependencies_added: "Lead 已增加前置依赖",
  task_dependency_change_rejected: "依赖调整未应用",
  task_note_added: "添加协作记录",
  subtask_proposed: "建议新增子任务",
  subtask_approved: "已批准子任务",
  subtask_dismissed: "已忽略子任务建议",
  followup_received: "已接收补充指令",
  followup_chat_accepted: "会话已接收补充指令",
  followup_agent_started: "Agent 已开始下一轮",
  followup_provider_waiting: "补充指令等待 Agent 执行名额",
  followup_steered: "当前轮已确认接收",
  followup_completed: "补充指令已完成",
  followup_held: "补充指令等待恢复",
  followup_stopped: "补充指令已停止",
  followup_failed: "补充指令投递失败",
  followup_uncertain: "补充指令结果待核对",
};

const formatTime = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function CanvasCollaborationActivity({ canvasId, run, live, initialNoteNodeId }: {
  canvasId: string; run: CollaborationRun; live: boolean; initialNoteNodeId?: string;
}) {
  const [events, setEvents] = useState<CollaborationEvent[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [composingNote, setComposingNote] = useState(Boolean(initialNoteNodeId));
  const cursor = useRef(0);
  const { id: runId, version: runVersion } = run;

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function read() {
      try {
        let more: boolean;
        do {
          const page = await listCollaborationEvents(canvasId, runId, cursor.current, controller.signal);
          if (controller.signal.aborted) return;
          const incoming = page.events.filter(event => event.sequence > cursor.current);
          more = page.has_more && page.next_after > cursor.current;
          cursor.current = Math.max(cursor.current, page.next_after);
          if (incoming.length) setEvents(current => [...current, ...incoming]);
        } while (more);
        setError("");
      } catch (value) {
        if (!controller.signal.aborted) setError(value instanceof Error ? value.message : "无法读取运行动态。");
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          if (live) timer = window.setTimeout(read, 2000);
        }
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [canvasId, runId, runVersion, live, refresh]);

  return (
    <section aria-label="运行动态" className="space-y-2">
      <button type="button" aria-expanded={composingNote} onClick={() => setComposingNote(value => !value)} className="secondary-button">
        {composingNote ? "收起记录输入" : "写协作记录"}
      </button>
      {composingNote && <CanvasNoteComposer canvasId={canvasId} run={run} initialNodeId={initialNoteNodeId}
        onPublished={() => setRefresh(value => value + 1)} />}
      {error && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900">
        <span role="alert">{error}</span>
        <button type="button" className="secondary-button" onClick={() => setRefresh(value => value + 1)}>重新读取</button>
      </div>}
      {events.length === 0 && !error && <p className="py-3 text-sm text-slate-600" role="status">{loading ? "正在读取运行动态…" : "这次运行暂无动态记录。"}</p>}
      <ol className="divide-y divide-slate-100">
        {events.slice().reverse().map(event => <li key={event.sequence} data-event-sequence={event.sequence} className="flex gap-3 py-2.5 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-medium text-slate-800">{event.note ? `${canvasNoteKinds[event.note.kind]} · 记录 #${event.sequence}` : labels[event.kind] ?? "运行状态已更新"}</p>
            {event.node_title && <p className="mt-0.5 break-words text-xs text-slate-500">{event.node_title} · 第 {event.attempt} 次</p>}
            {event.announcement_version && <p className="mt-0.5 text-xs text-slate-500">
              公告 v{event.announcement_version}{event.announcement && ` · ${event.announcement.author}`}{event.announcement?.source_agent && " · Lead 代发"}
            </p>}
            {event.announcement && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{event.announcement.text}</p>}
            {event.goal_version && <p className="mt-0.5 text-xs text-slate-500">目标 v{event.goal_version}{event.goal_revision && ` · ${event.goal_revision.author}`}</p>}
            {event.goal_revision && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{event.goal_revision.text}</p>}
            {event.materials_version && <p className="mt-0.5 text-xs text-slate-500">资料 v{event.materials_version}{event.materials_author && ` · ${event.materials_author}`}</p>}
            {!!event.handoff_count && <p className="mt-0.5 text-xs text-slate-500">已固定 {event.handoff_count} 项上游交接</p>}
            {event.acceptance_receipt && <>
              <p className="mt-0.5 text-xs text-slate-500">{event.acceptance_receipt.author} · 验收通过</p>
              {event.acceptance_receipt.comment && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{event.acceptance_receipt.comment}</p>}
            </>}
            {event.note && <>
              <p className="mt-0.5 text-xs text-slate-500">{event.note.author}{event.note.authored_by_agent ? " · Agent 记录" : event.note.source_agent && " · 引用 Agent 回复"}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{event.note.text}</p>
            </>}
            {event.dependency_change && <>
              <p className="mt-0.5 break-words text-xs text-slate-500">{event.dependency_change.lead_title} · 第 {event.dependency_change.lead_attempt} 次尝试</p>
              <p className="mt-1 break-words text-sm text-slate-700">{event.dependency_change.reason ?? `新增前置任务 ${event.dependency_change.added.map(task => task.title).join("、")}`}</p>
            </>}
          </div>
          <time dateTime={event.occurred_at} className="shrink-0 pt-0.5 text-xs tabular-nums text-slate-500">{formatTime.format(new Date(event.occurred_at))}</time>
        </li>)}
      </ol>
    </section>
  );
}
