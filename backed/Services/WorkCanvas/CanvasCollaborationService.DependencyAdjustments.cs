using System.Text.Json;
using System.Text.Json.Serialization;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.WorkCanvas;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    internal sealed record AgentDependencyAddition([property: JsonPropertyName("node_id")] string? NodeId,
        [property: JsonPropertyName("add_depends_on")] IReadOnlyList<string?>? AddDependsOn);

    internal static Plan ApplyApprovedDependencyAdditions(Plan plan, Step lead, IReadOnlyList<AgentDependencyAddition?> changes,
        List<AiWorkCanvasCollaborationEvent> events)
    {
        if (plan.Scope != "team" || plan.DependencyLeadNodeId != lead.NodeId || lead.Status != "completed" || changes.Count == 0)
            return plan;
        Plan Reject(string reason)
        {
            events.Add(DependencyEvent(lead, lead, [], reason));
            return plan;
        }

        if (changes.Count > MaxTasks) return Reject("一次只能调整本次运行中已批准的任务。");
        var tasks = plan.Steps.ToDictionary(task => task.NodeId, StringComparer.Ordinal);
        var additions = new Dictionary<string, string[]>(StringComparer.Ordinal);
        foreach (var change in changes)
        {
            if (change?.NodeId is not { } id || !tasks.TryGetValue(id, out var task) || task.Status != "pending")
                return Reject("只能调整本次运行尚未领取的任务。");
            if (change.AddDependsOn is not { Count: > 0 and < MaxTasks } inputs || inputs.Any(input => input == null || input == id || !tasks.ContainsKey(input)) ||
                additions.ContainsKey(id)) return Reject("每项任务只能调整一次，前置依赖须引用本次运行中的其他任务。");
            additions.Add(id, inputs.Select(input => input!).Except(task.Dependencies, StringComparer.Ordinal).ToArray());
        }
        var next = plan.Steps.Select(task => additions.TryGetValue(task.NodeId, out var ids) && ids.Length > 0
            ? task with { Dependencies = [.. task.Dependencies, .. ids], ReadyAt = null } : task).ToList();
        try { EnsureAcyclic(next.ToDictionary(task => task.NodeId, task => task.Dependencies)); }
        catch (CanvasCollaborationException) { return Reject("调整会造成循环依赖。"); }

        if (additions.Values.All(ids => ids.Length == 0)) return plan;
        foreach (var (id, inputIds) in additions)
        {
            if (inputIds.Length == 0) continue;
            events.Add(DependencyEvent(lead, tasks[id], inputIds.Select(input => new CanvasDependencyNode(input, tasks[input].Title)).ToArray()));
        }
        return plan with { Steps = next, HasDependencyAdjustments = true };
    }

    private static AiWorkCanvasCollaborationEvent DependencyEvent(Step lead, Step task, IReadOnlyList<CanvasDependencyNode> added, string? reason = null)
        => new()
        {
            Kind = reason == null ? "task_dependencies_added" : "task_dependency_change_rejected",
            Status = reason == null ? "applied" : "rejected", NodeId = task.NodeId, NodeTitle = task.Title, Attempt = task.Attempt,
            DependencyChangeJson = JsonSerializer.Serialize(new CanvasDependencyChange(lead.NodeId, lead.Title, lead.Attempt, added, reason), Json),
        };
}
