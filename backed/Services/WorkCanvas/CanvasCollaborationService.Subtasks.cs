using System.Text.Json;
using System.Text.Json.Serialization;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    private const int MaxProposalsPerReport = 3;
    private const int MaxProposalsPerRun = 30;

    internal sealed record SubtaskProposal(string Id, string Title, string Instruction, string SourceNodeId, int SourceAttempt, long ProjectId)
    {
        public string? ExpectedDeliverable { get; init; }
        public string Status { get; set; } = "pending";
        public string? ApprovedNodeId { get; set; }
        public string? DecisionCommandId { get; set; }
        public string? DecisionHash { get; set; }
    }

    private sealed record AgentProposedTask(string Title, string Instruction,
        [property: JsonPropertyName("expected_deliverable")] string? ExpectedDeliverable = null);

    private static bool CanProposeSubtasks(Plan plan, Step step) => plan.Scope == "team" && step.ProjectId.HasValue &&
        plan.Steps.Count < MaxTasks && plan.SubtaskProposals.Count < MaxProposalsPerRun;

    private static void CollectSubtaskProposals(Plan plan, Step step, IReadOnlyList<AgentProposedTask?>? tasks,
        List<AiWorkCanvasCollaborationEvent> events)
    {
        if (!CanProposeSubtasks(plan, step) || tasks is not { Count: > 0 and <= MaxProposalsPerReport }) return;
        for (var index = 0; index < tasks.Count && plan.SubtaskProposals.Count < MaxProposalsPerRun; index++)
        {
            if (tasks[index] is not { } item || item.Title?.Trim() is not { Length: > 0 and <= 160 } title ||
                item.Instruction?.Trim() is not { Length: > 0 and <= 4000 } instruction ||
                item.ExpectedDeliverable?.Trim().Length > MaxExpectedDeliverableCharacters) continue;
            var id = Hash(FormattableString.Invariant($"agent-subtask:{step.CommandId}:{index}"));
            if (plan.SubtaskProposals.Any(proposal => proposal.Id == id)) continue;
            plan.SubtaskProposals.Add(new(id, title, instruction, step.NodeId, step.Attempt, step.ProjectId!.Value)
            {
                ExpectedDeliverable = NormalizeExpectedDeliverable(item.ExpectedDeliverable),
            });
            events.Add(new AiWorkCanvasCollaborationEvent
            {
                Kind = "subtask_proposed", Status = "pending", NodeId = step.NodeId, NodeTitle = step.Title,
                Attempt = step.Attempt, SubtaskProposalId = id,
            });
        }
    }

    public CanvasCollaborationRun DecideSubtask(AuthenticatedUser user, string canvasId, string runId, string proposalId, CanvasSubtaskDecision request)
    {
        if (!Guid.TryParseExact(request.CommandId, "N", out var command) || request.Action is not ("approve" or "dismiss") ||
            proposalId.Length != 64 || !proposalId.All(Uri.IsHexDigit))
            throw new CanvasCollaborationException("子任务审批请求无效。");
        var approval = request.Action == "approve";
        if (!approval && (request.Title != null || request.Instruction != null || request.Agent != null || request.DependsOn != null ||
            request.WriteRepositoryId != null || request.ExpectedDeliverable != null))
            throw new CanvasCollaborationException("忽略建议时无需提交执行设置。");
        if (request.ExpectedDeliverable?.Trim().Length > MaxExpectedDeliverableCharacters)
            throw new CanvasCollaborationException($"每项任务的预期交付不能超过 {MaxExpectedDeliverableCharacters} 字。");
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var commandId = command.ToString("N");
        var fingerprint = Hash(JsonSerializer.Serialize(request with { CommandId = commandId }, Json));
        var lookupId = proposalId.ToUpperInvariant();
        for (var retry = 0; retry < 3; retry++)
        {
            var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
                ?? throw new CanvasCollaborationException("协同运行不存在。");
            var plan = ReadPlan(row);
            var proposal = plan.SubtaskProposals.SingleOrDefault(item => item.Id == lookupId)
                ?? throw new CanvasCollaborationException("子任务建议不存在。");
            var sourceRequest = new CanvasCollaborationAction(row.Version, "subtask", proposal.SourceNodeId, proposal.SourceAttempt);
            var source = RequireTaskForAction(db, user, plan, sourceRequest);
            if (plan.SubtaskProposals.Any(item => item.Id != proposal.Id && item.DecisionCommandId == commandId)) throw StateChanged();
            if (proposal.DecisionCommandId == commandId)
            {
                if (proposal.DecisionHash != fingerprint) throw StateChanged();
                return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
            }
            if (proposal.Status != "pending" || plan.Scope != "team" || source.Status != "completed" || source.ProjectId != proposal.ProjectId)
                throw StateChanged();

            proposal.DecisionCommandId = commandId;
            proposal.DecisionHash = fingerprint;
            if (!approval)
            {
                proposal.Status = "dismissed";
                if (Save(db, row, plan, row.Status, ProposalDecisionEvent(proposal, source), requireOpenCanvas: true))
                    return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
                continue;
            }

            if (row.Status is not ("running" or "paused" or "completed" or "failed") || plan.Steps.Count >= MaxTasks)
                throw new CanvasCollaborationException("当前运行无法再添加子任务。每次运行最多包含 10 项任务。", conflict: true);
            var generated = PrepareApprovedSubtask(db, user, canvasId, plan, proposal, request);
            var createdNode = generated.Nodes[proposal.Id];
            var session = generated.Sessions[createdNode.ChatSessionId!];
            var agent = generated.DraftNodes[proposal.Id].Agent!;
            var included = plan.Steps.Select(item => item.NodeId).ToHashSet(StringComparer.Ordinal);
            var dependencies = ValidateDependencies(createdNode.Id, request.DependsOn, included)
                .Append(source.NodeId).Distinct(StringComparer.Ordinal).ToArray();
            var step = new Step(createdNode.Id, session.Id, proposal.ProjectId, session.Title, agent, null,
                (request.Instruction ?? proposal.Instruction).Trim(), [], dependencies)
            {
                WriteRepositoryId = request.WriteRepositoryId,
                ExpectedDeliverable = NormalizeExpectedDeliverable(request.ExpectedDeliverable ?? proposal.ExpectedDeliverable),
                Area = source.Area,
            };
            plan.Steps.Add(step);
            proposal.ApprovedNodeId = step.NodeId;
            proposal.Status = "approved";
            plan = plan with { CreatedTaskNodes = true };

            var status = row.Status == "paused" ? "paused" : "running";
            if (SaveAndWake(db, row, plan, status, ProposalDecisionEvent(proposal, step), saveRelated: () =>
            {
                _ = RequireTaskForAction(db, user, plan, sourceRequest);
                CanvasCollaborationMaterials.RequireRead(db, user, plan.Materials);
                SaveNewCanvasNodes(db, user, canvasId, generated, plan.Steps, addToCanvas: true);
            })) return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
        }
        throw StateChanged();
    }

    private NewCanvasNodes PrepareApprovedSubtask(ISqlSugarClient db, AuthenticatedUser user, string canvasId, Plan plan,
        SubtaskProposal proposal, CanvasSubtaskDecision request)
    {
        var title = (request.Title ?? proposal.Title).Trim();
        if (title.Length is < 1 or > 160 || (request.Instruction ?? proposal.Instruction).Trim().Length is < 1 or > 4000)
            throw new CanvasCollaborationException("请填写子任务名称和任务说明。");
        var agent = request.Agent ?? "codex";
        RequireExecutionAssignment(db, proposal.ProjectId, agent, request.WriteRepositoryId);
        CanvasCollaborationMaterials.RequireRead(db, user, plan.Materials);
        var generated = new NewCanvasNodes(user.Id, canvasId, proposal.ProjectId);
        generated.Add(proposal.Id, title, agent);
        return generated;
    }

    private void RequireExecutionAssignment(ISqlSugarClient db, long? projectId, string agent, long? writeRepositoryId)
    {
        if (agent is not ("codex" or "default" or DshChatService.AgentId) ||
            (agent == DshChatService.AgentId && (!projectId.HasValue || !DeepSeekAvailable(db, projectId))))
            throw new CanvasCollaborationException("所选 Agent 当前无法执行该项目的协同任务。");
        if (writeRepositoryId is long repositoryId && (agent != "codex" || !projectId.HasValue ||
            !db.Queryable<AiCodeRepository>().Any(repo => repo.Id == repositoryId && repo.ProjectId == projectId && !repo.IsDeleted)))
            throw new CanvasCollaborationException("隔离修改须由 Codex 执行，并使用该项目已登记的仓库。");
    }

    private static AiWorkCanvasCollaborationEvent ProposalDecisionEvent(SubtaskProposal proposal, Step step) => new()
    {
        Kind = proposal.Status == "approved" ? "subtask_approved" : "subtask_dismissed", Status = proposal.Status,
        NodeId = step.NodeId, NodeTitle = step.Title, Attempt = step.Attempt, SubtaskProposalId = proposal.Id,
    };
}
