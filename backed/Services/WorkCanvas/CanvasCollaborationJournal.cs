using System.Text.Json;
using AiAgent.Backend.Entities.WorkCanvas;
using SqlSugar;
using static AiAgent.Backend.Services.WorkCanvas.CanvasCollaborationService;

namespace AiAgent.Backend.Services.WorkCanvas;

internal static class CanvasCollaborationJournal
{
    internal static void Append(ISqlSugarClient db, AiWorkCanvasCollaboration run, int runVersion,
        IReadOnlyList<AiWorkCanvasCollaborationEvent> events, bool requireOpenCanvas = false)
    {
        if (events.Count == 0) return;
        if (db.Ado.Transaction == null) throw new InvalidOperationException("Collaboration events require a run transaction.");

        // The canvas row is the sequence lock. An identity column can allocate IDs
        // out of commit order, which would let an incremental reader miss events.
        var count = events.Count;
        var reserved = db.Updateable<AiWorkCanvas>()
            .SetColumns(x => x.CollaborationSequence == SqlFunc.IsNull(x.CollaborationSequence, 0L) + count)
            .Where(x => x.Id == run.CanvasId && x.UserId == run.UserId && (!requireOpenCanvas || x.IsArchived == false || x.IsArchived == null))
            .ExecuteCommand();
        if (reserved != 1) throw new CanvasCollaborationException("工作画布已不可访问。");
        var end = db.Queryable<AiWorkCanvas>().Where(x => x.Id == run.CanvasId).Select(x => x.CollaborationSequence).First()!.Value;
        var occurredAt = DateTime.UtcNow;
        var sequence = end - count;
        foreach (var item in events)
        {
            item.CanvasId = run.CanvasId;
            item.Sequence = ++sequence;
            item.RunId = run.Id;
            item.RunVersion = runVersion;
            if (item.OccurredAt == default) item.OccurredAt = occurredAt;
        }
        db.Insertable(events.ToList()).ExecuteCommand();
    }

    internal static List<AiWorkCanvasCollaborationEvent> Transitions(Plan previous, Plan next, string before, string status,
        IReadOnlyList<AiWorkCanvasCollaborationEvent>? agentEvents = null)
    {
        var old = previous.Steps.ToDictionary(step => step.NodeId);
        var events = new List<AiWorkCanvasCollaborationEvent>();
        var claims = new List<AiWorkCanvasCollaborationEvent>();
        foreach (var step in next.Steps)
        {
            if (!old.TryGetValue(step.NodeId, out var prior)) continue;
            if (prior.Attempt == step.Attempt && prior.DeliveryStage != step.DeliveryStage)
            {
                if (prior.DeliveryStage == null && step.DeliveryStage is ("accepted" or "preparing" or "waiting_provider" or "started"))
                    events.Add(TaskEvent(step, "task_delivery_accepted", "queued"));
                if (prior.DeliveryStage is (null or "accepted") && step.DeliveryStage is ("preparing" or "waiting_provider" or "started"))
                    events.Add(TaskEvent(step, "task_preparing", "preparing"));
                if (step.DeliveryStage == "started") events.Add(TaskEvent(step, "task_started", "running"));
                if (step.DeliveryStage == "waiting_provider") events.Add(TaskEvent(step, "task_provider_waiting", "waiting_provider"));
            }
            if (!prior.StopRequested && step.StopRequested)
                events.Add(TaskEvent(step, "task_stop_requested", "stopping"));
            if (prior.Attempt == step.Attempt && prior.Status == step.Status) continue;
            var kind = prior.SessionId != step.SessionId ? "task_reassigned" : prior.Attempt != step.Attempt ? "task_retried" :
                step.Status == "running" ? "task_claimed" : $"task_{step.Status}";
            var entry = TaskEvent(step, kind, step.Status);
            if (kind == "task_claimed") claims.Add(entry);
            else events.Add(entry);
            if (prior.WriteArtifact == null && step.WriteArtifact != null)
                events.Add(TaskEvent(step, "task_artifact_captured", step.WriteArtifact.DiffValid ? "validated" : "validation_failed"));
        }
        if (before != status)
        {
            var kind = (before, status) switch
            {
                ("paused", "running") => "run_resumed",
                (_, "stopping") => "run_stop_requested",
                (_, "running") => "run_rescheduled",
                _ => $"run_{status}"
            };
            var receipt = status == "accepted" ? next.AcceptanceReceipt : null;
            events.Add(new()
            {
                Kind = kind, Status = status, OccurredAt = receipt?.AcceptedAt ?? default,
                AcceptanceReceiptJson = receipt == null ? null : JsonSerializer.Serialize(receipt)
            });
        }
        // Agent records and announcements belong to the completed attempts, before dependent claims.
        if (agentEvents != null) events.AddRange(agentEvents);
        events.AddRange(claims);
        var priorFollowups = previous.Followups.ToDictionary(item => item.Id);
        foreach (var item in next.Followups)
        {
            var step = next.Steps.Single(candidate => candidate.NodeId == item.NodeId);
            void AddFollowup(string kind, string state)
            {
                events.Add(new()
                {
                    Kind = kind, Status = state, NodeId = item.NodeId, NodeTitle = step.Title,
                    Attempt = item.Attempt, FollowupId = item.Id
                });
            }
            if (!priorFollowups.TryGetValue(item.Id, out var prior))
            {
                AddFollowup("followup_received", "pending");
                continue;
            }
            if (prior.DeliveryStage != item.DeliveryStage)
            {
                if (prior.DeliveryStage == null && item.DeliveryStage is ("accepted" or "preparing" or "waiting_provider" or "started"))
                    AddFollowup("followup_chat_accepted", "queued");
                if (item.DeliveryStage == "started") AddFollowup("followup_agent_started", "running");
                if (item.DeliveryStage == "waiting_provider") AddFollowup("followup_provider_waiting", "waiting_provider");
            }
            if (prior.Status != item.Status && item.Status != "running")
                AddFollowup("followup_" + item.Status, item.Status);
        }
        return events;
    }

    private static AiWorkCanvasCollaborationEvent TaskEvent(Step step, string kind, string status) => new()
    {
        Kind = kind, Status = status, NodeId = step.NodeId, NodeTitle = step.Title, Attempt = step.Attempt,
        AnnouncementVersion = kind == "task_claimed" ? step.AnnouncementVersion : null,
        GoalVersion = kind == "task_claimed" ? step.GoalVersion : null,
        MaterialsVersion = kind == "task_claimed" ? step.MaterialsVersion : null,
        HandoffCount = kind == "task_claimed" && step.Handoffs is { Length: > 0 } handoffs ? handoffs.Length : null
    };
}
