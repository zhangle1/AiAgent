using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed class CanvasCollaborationException(string message, bool conflict = false) : InvalidOperationException(message)
{
    public bool IsConflict { get; } = conflict;
}

public sealed partial class CanvasCollaborationService(ISqlSugarClient database, IWorkCanvasService canvases, IConfiguration configuration,
    CanvasCollaborationMaterials? materials = null, CanvasCollaborationWakeup? wakeup = null)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private const int MaxTasks = 10;
    internal const int MaxExpectedDeliverableCharacters = 1000;

    internal sealed record Plan(string Goal, string Scope, string ApprovalHash, List<Step> Steps,
        IReadOnlyList<LeadCandidate>? LeadCandidates = null, string? SourceRunId = null, string? Acceptance = null,
        CanvasAnnouncement? CurrentAnnouncement = null)
    {
        public List<Followup> Followups { get; init; } = [];
        public List<CanvasMaterialSnapshot> Materials { get; init; } = [];
        public int MaterialsVersion { get; init; } = 1;
        public List<SubtaskProposal> SubtaskProposals { get; init; } = [];
        public List<CanvasAreaNote> AreaNotes { get; init; } = [];
        public bool AreaFiles { get; init; }
        public CanvasPlanningLead? PlanningLead { get; init; }
        public bool ProposeNewTasks { get; init; }
        public bool CreatedTaskNodes { get; init; }
        public bool CollectAgentReports { get; init; }
        public string? AnnouncementLeadNodeId { get; init; }
        public string? DependencyLeadNodeId { get; init; }
        public bool HasDependencyAdjustments { get; init; }
        public CanvasGoalRevision? GoalRevision { get; init; }
        public CanvasAcceptanceReceipt? AcceptanceReceipt { get; init; }
        public DateTime? StopRequestedAt { get; init; }
        public int MaxParallelTasks { get; init; } = MaxTasks;
    }
    internal sealed record LeadCandidate(string NodeId, string Title, string? Role);
    internal sealed record Step(string NodeId, string SessionId, long? ProjectId, string Title, string Agent,
        string? ModelId, string Instruction, string[] Skills, string[] Dependencies)
    {
        public string Status { get; set; } = "pending";
        public bool StopRequested { get; set; }
        public DateTime? StopRequestedAt { get; set; }
        public string CommandId { get; set; } = NewChatCommandId();
        public int Attempt { get; set; } = 1;
        public string? DeliveryStage { get; set; }
        public long? MessageId { get; set; }
        public string? Error { get; set; }
        public long? WriteRepositoryId { get; init; }
        public long? ProjectTaskId { get; init; }
        public string? TaskSnapshotSha256 { get; init; }
        public string? ExpectedDeliverable { get; init; }
        public string? Area { get; init; }
        public string[]? ReadAreas { get; init; }
        public int? AreaVersion { get; set; }
        public Dictionary<string, int>? ReadAreaVersions { get; set; }
        public CanvasWriteArtifact? WriteArtifact { get; set; }
        public int? AnnouncementVersion { get; set; }
        public int? GoalVersion { get; set; }
        public int? MaterialsVersion { get; set; }
        public CanvasTaskHandoff[]? Handoffs { get; set; }
        public CanvasTaskDeliverable[]? Deliverables { get; set; }
        public DateTime? ReadyAt { get; set; }
        public List<AttemptRecord> PreviousAttempts { get; init; } = [];
    }

    internal sealed record AttemptRecord(string CommandId, string Status, string? Error, CanvasWriteArtifact? WriteArtifact = null,
        int? AnnouncementVersion = null, long? MessageId = null,
        string? SessionId = null, string? Agent = null, string? ModelId = null, long? WriteRepositoryId = null,
        string? ReassignmentCommandId = null, string? ReassignmentHash = null, CanvasTaskHandoff[]? Handoffs = null,
        CanvasTaskDeliverable[]? Deliverables = null);

    public IReadOnlyList<CanvasCollaborationRun> List(AuthenticatedUser user, string canvasId)
    {
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var rows = db.Queryable<AiWorkCanvasCollaboration>().Where(x => x.UserId == user.Id && x.CanvasId == canvasId)
            .OrderByDescending(x => x.CreatedAt).OrderByDescending(x => x.Id).Take(30).ToList()
            .Select(row => (Row: row, Plan: ReadPlan(row))).ToList();
        var projectIds = rows.Any(row => HasRestrictedDetails(row.Plan))
            ? ActiveProjectIds(db, user) : [];
        var legacyIds = rows.Where(item => item.Plan.PlanningLead == null && item.Plan.SourceRunId != null && CanReadRunDetails(item.Plan, projectIds))
            .Select(item => item.Plan.SourceRunId!).Distinct().ToArray();
        var legacyLeads = legacyIds.Length == 0 ? new Dictionary<string, CanvasPlanningLead>() : db.Queryable<AiWorkCanvasCollaboration>()
            .Where(item => item.UserId == user.Id && item.CanvasId == canvasId && legacyIds.Contains(item.Id)).ToList()
            .Select(item => (item.Id, Plan: ReadPlan(item))).Where(item => item.Plan.Scope == "lead" && CanReadRunDetails(item.Plan, projectIds))
            .ToDictionary(item => item.Id, item => PlanningLeadSnapshot(item.Id, item.Plan.Steps[0]));
        return rows.Select(item => ToDto(item.Row, item.Plan, projectIds, item.Plan.SourceRunId is { } sourceId
            ? legacyLeads.GetValueOrDefault(sourceId) : null)).ToList();
    }

    public CanvasCollaborationEventPage ListEvents(AuthenticatedUser user, string canvasId, long after, int limit, string? runId)
    {
        if (after < 0 || limit is < 1 or > 100 || runId?.Length > 64)
            throw new CanvasCollaborationException("运行动态的查询参数无效。");
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var events = db.Queryable<AiWorkCanvasCollaborationEvent>()
            .Where(x => x.CanvasId == canvasId && x.Sequence > after)
            .WhereIF(!string.IsNullOrWhiteSpace(runId), x => x.RunId == runId)
            .OrderBy(x => x.Sequence).Take(limit + 1).ToList();
        var hasMore = events.Count > limit;
        if (hasMore) events.RemoveAt(limit);
        var detailRuns = events.Where(item => item.AnnouncementText != null || item.DependencyChangeJson != null || item.GoalRevisionJson != null ||
                item.MaterialsVersion != null || item.HandoffCount != null || item.AcceptanceReceiptJson != null)
            .Select(item => item.RunId).Distinct().ToArray();
        var projects = detailRuns.Length > 0 || events.Any(item => item.NoteId != null) ? ActiveProjectIds(db, user) : [];
        var readableNotes = ReadableNotes(db, user, events, projects);
        var canReadDetails = new HashSet<string>(StringComparer.Ordinal);
        if (detailRuns.Length > 0)
        {
            foreach (var run in db.Queryable<AiWorkCanvasCollaboration>()
                .Where(row => row.CanvasId == canvasId && row.UserId == user.Id && detailRuns.Contains(row.Id)).ToList())
                if (CanReadRunDetails(ReadPlan(run), projects)) canReadDetails.Add(run.Id);
        }
        return new(events.Select(item => new CanvasCollaborationEvent(item.Sequence, item.Kind, item.Status,
            item.RunId, item.RunVersion, item.NodeId, item.NodeTitle, item.Attempt, DateTime.SpecifyKind(item.OccurredAt, DateTimeKind.Utc),
            item.AnnouncementVersion, canReadDetails.Contains(item.RunId) && item.AnnouncementVersion is int version &&
                item.AnnouncementText is { } body && item.AnnouncementAuthor is { } author
                ? new CanvasAnnouncement(version, body, author, DateTime.SpecifyKind(item.OccurredAt, DateTimeKind.Utc), item.AnnouncementAgent) : null, item.FollowupId,
            readableNotes.GetValueOrDefault(item.Sequence), item.SubtaskProposalId,
            canReadDetails.Contains(item.RunId) && item.DependencyChangeJson != null
                ? JsonSerializer.Deserialize<CanvasDependencyChange>(item.DependencyChangeJson, Json) : null, item.GoalVersion,
            canReadDetails.Contains(item.RunId) && item.GoalRevisionJson != null
                ? JsonSerializer.Deserialize<CanvasGoalRevision>(item.GoalRevisionJson, Json) : null,
            canReadDetails.Contains(item.RunId) ? item.MaterialsVersion : null,
            canReadDetails.Contains(item.RunId) ? item.MaterialsAuthor : null,
            canReadDetails.Contains(item.RunId) ? item.HandoffCount : null,
            canReadDetails.Contains(item.RunId) && item.AcceptanceReceiptJson is { } receipt
                ? JsonSerializer.Deserialize<CanvasAcceptanceReceipt>(receipt, Json) : null)).ToList(),
            events.Count == 0 ? after : events[^1].Sequence, hasMore);
    }

    public CanvasCollaborationRun PublishAnnouncement(AuthenticatedUser user, string canvasId, string runId, CanvasAnnouncementRequest request)
    {
        if (!Guid.TryParseExact(request.CommandId, "N", out var commandId) || request.Text?.Trim() is not { Length: > 0 and <= 2000 } body)
            throw new CanvasCollaborationException("请输入 1 到 2000 字的团队公告。");
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var command = commandId.ToString("N");
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
                ?? throw new CanvasCollaborationException("协同运行不存在。");
            var plan = ReadPlan(row);
            var projects = ActiveProjectIds(db, user);
            if (plan.Scope != "team" || !CanReadRunDetails(plan, projects))
                throw new CanvasCollaborationException("当前团队运行不可访问。");
            var prior = db.Queryable<AiWorkCanvasCollaborationEvent>()
                .First(item => item.CanvasId == canvasId && item.RunId == runId && item.AnnouncementCommandId == command);
            if (prior != null)
            {
                if (!string.Equals(prior.AnnouncementText, body, StringComparison.Ordinal))
                    throw new CanvasCollaborationException("此公告编号已用于另一条内容。", conflict: true);
                if (prior.RunVersion > row.Version) continue;
                return ToDto(row, plan, projects);
            }
            if (row.Status is not ("running" or "paused"))
                throw new CanvasCollaborationException("请在运行中或暂停派单的团队里发布公告。", conflict: true);
            var author = string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias;
            var announcement = new CanvasAnnouncement((plan.CurrentAnnouncement?.Version ?? 0) + 1, body, author, DateTime.UtcNow);
            var updated = plan with { CurrentAnnouncement = announcement };
            var entry = new AiWorkCanvasCollaborationEvent
            {
                Kind = "run_announcement_published", Status = "published",
                AnnouncementCommandId = command, AnnouncementVersion = announcement.Version,
                AnnouncementText = body, AnnouncementAuthor = author, OccurredAt = announcement.PublishedAt
            };
            if (Save(db, row, updated, row.Status, entry, requireOpenCanvas: true)) return ToDto(row, updated, projects);
        }
        throw StateChanged();
    }

    internal CanvasCollaborationRun Approve(AuthenticatedUser user, string canvasId, CanvasCollaborationApproval request)
        => ApproveAsync(user, canvasId, request, CancellationToken.None).GetAwaiter().GetResult();

    public async Task<CanvasCollaborationRun> ApproveAsync(AuthenticatedUser user, string canvasId, CanvasCollaborationApproval request, CancellationToken token)
    {
        var approvalStarted = Stopwatch.GetTimestamp();
        if (!Guid.TryParseExact(request.CommandId, "N", out var commandId) || request.Goal?.Trim() is not { Length: > 0 and <= 8000 } goal
            || request.Scope is not ("lead" or "team" or "node") || request.Tasks is not { Count: > 0 and <= MaxTasks }
            || (request.Scope != "team" && request.Tasks.Count != 1)
            || (request.Scope != "team" && (request.SourceRunId != null || request.Acceptance != null))
            || request.Acceptance?.Length > 4000
            || request.Tasks.Any(task => task == null || string.IsNullOrWhiteSpace(task.NodeId) || task.Instruction?.Trim() is not { Length: > 0 and <= 4000 })
            || request.Tasks.Select(task => task.NodeId).Distinct(StringComparer.Ordinal).Count() != request.Tasks.Count)
            throw new CanvasCollaborationException("请填写任务目标，并为每个参与节点填写任务说明。每次最多加入 10 个节点。");
        if (request.Tasks.Any(task => task.ExpectedDeliverable?.Trim().Length > MaxExpectedDeliverableCharacters))
            throw new CanvasCollaborationException($"每项任务的预期交付不能超过 {MaxExpectedDeliverableCharacters} 字。");
        ValidateReadAreas(request.Tasks);
        if (request.AreaFiles == true && (request.Scope != "team" || request.Tasks.Any(task => CleanArea(task.Area) == null)))
            throw new CanvasCollaborationException("通过文件协作的团队任务必须指定写入区域。");

        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var id = Hash(user.Id + ":" + canvasId + ":" + commandId.ToString("N"));
        var fingerprint = Hash(JsonSerializer.Serialize(request, Json));
        var existing = db.Queryable<AiWorkCanvasCollaboration>().InSingle(id);
        if (existing != null) return Existing(db, user, existing, fingerprint);
        if (request.MaxParallelTasks is < 1 or > MaxTasks ||
            (request.Scope != "team" && request.MaxParallelTasks is not (null or 1)))
            throw new CanvasCollaborationException($"并行任务上限须在 1 到 {MaxTasks} 之间。单节点和 Lead 拟方案使用一个槽位。");

        var canvas = canvases.Get(user, canvasId) ?? throw new CanvasCollaborationException("当前画布不可访问。");
        var source = request.SourceRunId is { } sourceRunId ? ReadLead(db, user, canvasId, sourceRunId) : null;
        var importsTasks = request.Tasks.Any(task => task.ProjectTaskId != null || task.TaskSnapshotSha256 != null);
        var newNodes = request.NewLeadProjectId is long leadProject
            ? PrepareNewLead(user, canvas, request, leadProject, importsTasks)
            : importsTasks ? PrepareProjectTaskNodes(db, user, canvas, request)
            : source?.ProposeNewTasks == true ? PrepareProposedTasks(db, user, canvas, request, source)
            : null;
        var nodes = newNodes?.DraftNodes ?? canvas.Nodes.ToDictionary(x => x.Id);
        var participants = request.Tasks.Select(task => nodes.GetValueOrDefault(task.NodeId)
            ?? throw new CanvasCollaborationException("参与节点已移除，请重新确认分工。")).ToList();
        var ids = participants.Select(x => x.Id).ToHashSet();
        if (request.AnnouncementLeadNodeId != null && (request.Scope != "team" || !ids.Contains(request.AnnouncementLeadNodeId)))
            throw new CanvasCollaborationException("代发公告的 Lead 必须是这次批准的团队任务之一。");
        if (request.DependencyLeadNodeId != null && (request.Scope != "team" || !ids.Contains(request.DependencyLeadNodeId)))
            throw new CanvasCollaborationException("调整依赖的 Lead 必须是这次批准的团队任务之一。");
        var usesDeepSeek = participants.Any(node => ResolveAgent(node) == DshChatService.AgentId);
        var sessionIds = participants.Select(x => x.SessionId!).ToArray();
        var sessions = newNodes?.Sessions ?? db.Queryable<AiChatSession>().Where(x => sessionIds.Contains(x.Id) && x.UserId == user.Id && !x.IsDeleted && !x.IsArchived)
            .ToList().ToDictionary(x => x.Id);
        var projects = sessions.Values.Select(x => x.CodeProjectId).Distinct().ToList();
        if (sessions.Count != participants.Count || projects.Count != 1 ||
            (projects[0] is long projectId && !new ProjectAccessService(db).CanAccess(user, projectId)))
            throw new CanvasCollaborationException("参与节点须属于同一项目，且会话及项目仍可访问。");
        var deepSeekReady = (usesDeepSeek || request.Scope == "lead") && projects[0].HasValue && DeepSeekAvailable(db, projects[0]);
        if (usesDeepSeek && !deepSeekReady)
            throw new CanvasCollaborationException("DeepSeek Harness 需要可用的服务端运行配置和已登记的项目工作区。");
        var writeRepositories = request.Tasks.Select(task => task.WriteRepositoryId).OfType<long>().Distinct().ToList();
        if (writeRepositories.Count > 0 && (request.Scope == "lead" || projects[0] is not long writableProject ||
            db.Queryable<AiCodeRepository>().Count(repo => writeRepositories.Contains(repo.Id) && repo.ProjectId == writableProject && !repo.IsDeleted) != writeRepositories.Count))
            throw new CanvasCollaborationException("隔离修改只能选择该项目已登记的仓库，Lead 拟方案使用只读模式。");
        IReadOnlyList<CanvasMaterialSnapshot>? inherited = null;
        if (source != null)
        {
            if (source.Steps[0].ProjectId != projects[0])
                throw new CanvasCollaborationException("团队任务须与 Lead 方案属于同一项目。");
            CanvasCollaborationMaterials.RequireRead(db, user, source.Materials);
            inherited = source.Materials;
        }
        var edges = canvas.Edges.Where(edge => edge.RelationType == "produces" && ids.Contains(edge.SourceNodeId!)
            && ids.Contains(edge.TargetNodeId!)).ToLookup(edge => edge.TargetNodeId!);
        var steps = participants.Select((node, index) =>
        {
            var session = sessions[node.SessionId!];
            var agent = ResolveAgent(node);
            if (agent is not ("codex" or "default" or DshChatService.AgentId))
                throw new CanvasCollaborationException("此 Agent 暂不支持协同运行。请调整参与节点。");
            var assignment = request.Tasks[index];
            if (assignment.WriteRepositoryId != null && agent != "codex")
                throw new CanvasCollaborationException("隔离修改使用 Codex 节点。");
            var dependencies = assignment.DependsOn == null && request.AreaFiles != true
                ? edges[node.Id].Select(edge => edge.SourceNodeId!).Distinct().ToArray()
                : ValidateDependencies(assignment.NodeId, assignment.DependsOn, ids);
            var nodeId = newNodes?.Nodes[node.Id].Id ?? node.Id;
            if (newNodes != null) dependencies = dependencies.Select(id => newNodes.Nodes[id].Id).ToArray();
            return new Step(nodeId, session.Id, session.CodeProjectId, session.Title, agent,
                agent == DshChatService.AgentId ? null : node.ModelId ?? (node.Session?.Agent == agent ? node.Session.ModelId : null), assignment.Instruction.Trim(),
                node.Skills.ToArray(), dependencies)
            {
                WriteRepositoryId = assignment.WriteRepositoryId,
                ProjectTaskId = assignment.ProjectTaskId,
                TaskSnapshotSha256 = assignment.TaskSnapshotSha256,
                ExpectedDeliverable = request.Scope == "lead" ? null : NormalizeExpectedDeliverable(assignment.ExpectedDeliverable),
                Area = request.Scope == "team" ? CleanArea(assignment.Area) : null,
                ReadAreas = request.Scope == "team" ? NormalizeReadAreas(assignment) : null,
            };
        }).ToList();
        EnsureAcyclic(steps.ToDictionary(step => step.NodeId, step => step.Dependencies));

        var newLead = request.NewLeadProjectId.HasValue;
        var candidates = request.Scope == "lead" && !newLead ? LeadCandidates(db, user.Id, canvas.Nodes, steps[0], deepSeekReady) : null;
        AiChatSession? leadSession = null;
        if (request.Scope == "lead" && !newLead)
        {
            leadSession = NewLeadSession(user.Id, steps[0]);
            steps[0] = steps[0] with { SessionId = leadSession.Id };
        }
        var frozen = request.Materials is { Count: > 0 }
            ? await (materials ?? throw new CanvasCollaborationException("运行资料服务暂不可用。")).FreezeAsync(db, user, canvasId, request.Materials, inherited, token)
            : request.Materials == null && inherited != null ? [.. inherited] : [];
        token.ThrowIfCancellationRequested();
        var plan = new Plan(goal, request.Scope, fingerprint, steps, candidates, request.SourceRunId, request.Acceptance?.Trim())
        {
            Materials = frozen, ProposeNewTasks = newLead, CreatedTaskNodes = newNodes != null && !newLead,
            PlanningLead = source == null ? null : PlanningLeadSnapshot(request.SourceRunId!, source.Steps[0]),
            CollectAgentReports = request.Scope != "lead",
            AreaFiles = request.AreaFiles == true,
            MaxParallelTasks = request.Scope == "team" ? request.MaxParallelTasks ?? MaxTasks : 1,
            AnnouncementLeadNodeId = request.AnnouncementLeadNodeId == null ? null
                : newNodes?.Nodes[request.AnnouncementLeadNodeId].Id ?? request.AnnouncementLeadNodeId,
            DependencyLeadNodeId = request.DependencyLeadNodeId == null ? null
                : newNodes?.Nodes[request.DependencyLeadNodeId].Id ?? request.DependencyLeadNodeId,
        };
        var readyAt = DateTime.UtcNow;
        foreach (var root in steps.Where(step => step.Dependencies.Length == 0)) root.ReadyAt = readyAt;
        var row = new AiWorkCanvasCollaboration { Id = id, UserId = user.Id, CanvasId = canvasId, PlanJson = JsonSerializer.Serialize(plan, Json) };
        db.Ado.BeginTran();
        try
        {
            db.Insertable(row).ExecuteCommand();
            CanvasCollaborationJournal.Append(db, row, row.Version, [new() { Kind = "run_approved", Status = row.Status }], requireOpenCanvas: true);
            if (newNodes != null)
            {
                if (importsTasks) RecheckProjectTasks(db, user, newNodes.ProjectId, request);
                SaveNewCanvasNodes(db, user, canvasId, newNodes, steps, addToCanvas: !newLead);
            }
            if (leadSession != null) db.Insertable(leadSession).ExecuteCommand();
            db.Ado.CommitTran();
        }
        catch
        {
            db.Ado.RollbackTran();
            existing = db.Queryable<AiWorkCanvasCollaboration>().InSingle(id);
            if (existing == null) throw;
            return Existing(db, user, existing, fingerprint);
        }
        wakeup?.Notify();
        CanvasCollaborationMetrics.ApprovalCommitted(approvalStarted);
        return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
    }

    public CanvasLeadDraft GetLeadDraft(AuthenticatedUser user, string canvasId, string runId)
    {
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var plan = ReadLead(db, user, canvasId, runId);
        CanvasCollaborationMaterials.RequireRead(db, user, plan.Materials);
        return ReadLeadDraft(db, runId, plan);
    }

    internal static CanvasLeadDraft ReadLeadDraft(ISqlSugarClient db, string runId, Plan plan)
    {
        var lead = plan.Steps[0];
        var answer = db.Queryable<AiChatMessage>().Where(x => x.Id == lead.MessageId && x.SessionId == lead.SessionId && x.Role == "assistant")
            .Select(x => x.Content).First();
        return ParseLeadDraft(runId, plan, answer);
    }

    private static Plan ReadLead(ISqlSugarClient db, AuthenticatedUser user, string canvasId, string runId)
    {
        var row = db.Queryable<AiWorkCanvasCollaboration>().First(x => x.Id == runId && x.UserId == user.Id && x.CanvasId == canvasId);
        if (row?.Status is not ("completed" or "accepted"))
            throw new CanvasCollaborationException("当前画布没有这份已完成的 Lead 方案。");
        var plan = ReadPlan(row);
        if (plan.Scope != "lead" || plan.Steps is not [{ MessageId: not null } lead] ||
            (!plan.ProposeNewTasks && plan.LeadCandidates is not { Count: > 0 }))
            throw new CanvasCollaborationException("这次 Lead 运行没有可导入的方案。");
        var canReadSession = db.Queryable<AiChatSession>().Any(x => x.Id == lead.SessionId && x.UserId == user.Id && !x.IsDeleted && !x.IsArchived
            && x.CodeProjectId == lead.ProjectId);
        if (!canReadSession || (lead.ProjectId is long project && !new ProjectAccessService(db).CanAccess(user, project)))
            throw new CanvasCollaborationException("Lead 会话或项目已不可访问。");
        return plan;
    }

    private static CanvasLeadDraft ParseLeadDraft(string runId, Plan plan, string? answer)
    {
        const string invalidDraft = "Lead 回复无法导入。请查看原会话或手动编辑团队分工。";
        if (answer?.Trim() is not { Length: > 0 and <= 50000 } json) throw new CanvasCollaborationException(invalidDraft);
        if (!json.StartsWith('{'))
        {
            var blocks = System.Text.RegularExpressions.Regex.Matches(json,
                """(?im)^ {0,3}```json[ \t]*\r?\n(?<draft>[\s\S]*?)\r?\n {0,3}```[ \t]*\r?$""");
            if (blocks.Count != 1) throw new CanvasCollaborationException(invalidDraft);
            json = blocks[0].Groups["draft"].Value;
        }
        LeadAnswer? proposal;
        try { proposal = JsonSerializer.Deserialize<LeadAnswer>(json, Json); }
        catch (JsonException) { throw new CanvasCollaborationException(invalidDraft); }
        var eligible = plan.LeadCandidates?.Select(candidate => candidate.NodeId).ToHashSet(StringComparer.Ordinal);
        if (proposal?.Tasks is not { Count: > 0 and <= MaxTasks } tasks || proposal.Acceptance?.Length > 4000 ||
            tasks.Any(task => task == null || task.Instruction?.Trim() is not { Length: > 0 and <= 4000 } ||
                task.ExpectedDeliverable?.Trim().Length > MaxExpectedDeliverableCharacters || !ValidArea(task.Area) ||
                (plan.ProposeNewTasks
                    ? !IsProposedTaskKey(task.NodeId) || task.Title?.Trim() is not { Length: > 0 and <= 160 }
                    : eligible?.Contains(task.NodeId) != true)) ||
            tasks.Select(task => task.NodeId).Distinct(StringComparer.Ordinal).Count() != tasks.Count)
            throw new CanvasCollaborationException(invalidDraft);
        ValidateReadAreas(tasks);
        var ids = tasks.Select(task => task.NodeId).ToHashSet(StringComparer.Ordinal);
        var normalized = tasks.Select(task => new CanvasTaskAssignment(task.NodeId, task.Instruction.Trim(), ValidateDependencies(task.NodeId, task.DependsOn, ids),
            Title: plan.ProposeNewTasks ? task.Title!.Trim() : null, ExpectedDeliverable: NormalizeExpectedDeliverable(task.ExpectedDeliverable),
            Area: CleanArea(task.Area), ReadAreas: NormalizeReadAreas(task))).ToList();
        EnsureAcyclic(normalized.ToDictionary(task => task.NodeId, task => task.DependsOn!.ToArray()));
        return new(runId, plan.Goal, normalized, proposal.Acceptance?.Trim(), plan.Materials,
            plan.ProposeNewTasks ? plan.Steps[0].ProjectId : null);
    }

    private sealed record LeadAnswer(IReadOnlyList<CanvasTaskAssignment> Tasks, string? Acceptance);

    private static CanvasPlanningLead PlanningLeadSnapshot(string runId, Step lead) => new(runId,
        new(lead.NodeId, lead.SessionId, lead.Title, lead.Agent, lead.Status, lead.Instruction, [], lead.Error,
            lead.Attempt, DeliveryStage: lead.DeliveryStage, ProjectId: lead.ProjectId));

    private static string? LiveCommandId(Step task) =>
        task.Status is ("running" or "failed") && task.DeliveryStage is ("preparing" or "waiting_provider" or "started") ? task.CommandId : null;

    private static string? NormalizeExpectedDeliverable(string? text) => text?.Trim() is { Length: > 0 } value ? value : null;

    private static IReadOnlyList<LeadCandidate> LeadCandidates(ISqlSugarClient db, string userId, List<WorkCanvasNodeDto> nodes, Step lead, bool deepSeekReady)
    {
        var ids = nodes.Select(node => node.SessionId).ToArray();
        var eligible = db.Queryable<AiChatSession>().Where(x => ids.Contains(x.Id) && x.UserId == userId && !x.IsDeleted && !x.IsArchived
            && x.CodeProjectId == lead.ProjectId).Select(x => x.Id).ToList().ToHashSet(StringComparer.Ordinal);
        return nodes.Where(node => node.SessionId != null && eligible.Contains(node.SessionId) &&
                (ResolveAgent(node) is "codex" or "default" || (deepSeekReady && ResolveAgent(node) == DshChatService.AgentId)))
            .OrderBy(node => node.Id != lead.NodeId).ThenBy(node => node.Id, StringComparer.Ordinal).Take(MaxTasks)
            .Select(node => new LeadCandidate(node.Id, node.Session?.Title ?? "会话", node.Role)).ToList();
    }

    private bool DeepSeekAvailable(ISqlSugarClient db, long? projectId)
    {
        if (!DshChatService.IsConfigured(configuration)) return false;
        try { _ = DshChatService.ResolveWorkspacePath(db, projectId); return true; }
        catch (Exception error) when (error is InvalidOperationException or ArgumentException or IOException or NotSupportedException)
        { return false; }
    }

    private static string ResolveAgent(WorkCanvasNodeDto node) => node.Agent ?? node.Session?.Agent?.ToLowerInvariant() ?? "default";

    public CanvasCollaborationRun Change(AuthenticatedUser user, string canvasId, string runId, CanvasCollaborationAction request)
    {
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var row = db.Queryable<AiWorkCanvasCollaboration>().First(x => x.Id == runId && x.UserId == user.Id && x.CanvasId == canvasId)
            ?? throw new CanvasCollaborationException("协同运行不存在。");
        var plan = ReadPlan(row);
        if (row.Version != request.Version) throw StateChanged();
        AiChatSession? leadSession = null;
        var next = (request.Action, row.Status) switch
        {
            ("pause", "running") => "paused",
            ("resume", "paused") => "running",
            ("stop", "running" or "paused") => "stopping",
            ("stop_task", "running" or "paused") => StopTask(RequireTaskForAction(db, user, plan, request), request, row.Status),
            ("retry", "failed" or "paused" or "running") =>
                Retry(plan, RequireTaskForAction(db, user, plan, request), row.Status, user.Id, out leadSession),
            ("accept", "completed") when plan.Scope != "lead" => "accepted",
            _ => throw StateChanged()
        };
        if (next == "stopping") plan = plan with { StopRequestedAt = DateTime.UtcNow };
        if (next == "accepted")
        {
            if (!CanReadRunDetails(plan, ActiveProjectIds(db, user))) throw new CanvasCollaborationException("当前项目不可访问，无法验收。");
            var comment = request.AcceptanceComment?.Trim();
            if (comment?.Length > 2000) throw new CanvasCollaborationException("验收说明不能超过 2000 字。");
            var author = string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias;
            var receipt = new CanvasAcceptanceReceipt(author, DateTime.UtcNow, string.IsNullOrEmpty(comment) ? null : comment);
            plan = plan with { AcceptanceReceipt = receipt };
        }
        Action? saveSession = leadSession == null ? null : () => db.Insertable(leadSession).ExecuteCommand();
        if (!SaveAndWake(db, row, plan, next, saveRelated: saveSession)) throw StateChanged();
        return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
    }

    private bool SaveAndWake(ISqlSugarClient db, AiWorkCanvasCollaboration row, Plan plan, string status,
        AiWorkCanvasCollaborationEvent? additionalEvent = null, Action? saveRelated = null)
    {
        if (!Save(db, row, plan, status, additionalEvent, requireOpenCanvas: true, saveRelated: saveRelated)) return false;
        wakeup?.Notify();
        return true;
    }

    internal static bool CanvasAvailable(ISqlSugarClient db, string ownerId, string canvasId) =>
        db.Queryable<AiWorkCanvas>().Any(x => x.Id == canvasId && x.UserId == ownerId && (x.IsArchived == false || x.IsArchived == null));

    internal static Plan ReadPlan(AiWorkCanvasCollaboration row) => JsonSerializer.Deserialize<Plan>(row.PlanJson, Json)!;

    internal static bool Save(ISqlSugarClient db, AiWorkCanvasCollaboration row, Plan plan, string status,
        AiWorkCanvasCollaborationEvent? additionalEvent = null, bool requireOpenCanvas = false,
        IReadOnlyList<AiWorkCanvasCollaborationEvent>? agentEvents = null, Action? saveRelated = null)
    {
        var blob = JsonSerializer.Serialize(plan, Json);
        var version = row.Version + 1;
        var events = CanvasCollaborationJournal.Transitions(ReadPlan(row), plan, row.Status, status, agentEvents);
        if (additionalEvent != null) events.Add(additionalEvent);
        db.Ado.BeginTran();
        try
        {
            var updated = db.Updateable<AiWorkCanvasCollaboration>()
                .SetColumns(x => new AiWorkCanvasCollaboration { Version = version, PlanJson = blob, Status = status })
                .Where(x => x.Id == row.Id && x.Version == row.Version).ExecuteCommand();
            if (updated != 1)
            {
                db.Ado.RollbackTran();
                return false;
            }
            CanvasCollaborationJournal.Append(db, row, version, events, requireOpenCanvas);
            saveRelated?.Invoke();
            db.Ado.CommitTran();
        }
        catch
        {
            db.Ado.RollbackTran();
            throw;
        }
        row.Version = version;
        row.Status = status;
        row.PlanJson = blob;
        return true;
    }

    private static Step RequireTaskForAction(ISqlSugarClient db, AuthenticatedUser user, Plan plan, CanvasCollaborationAction request)
    {
        var step = plan.Steps.SingleOrDefault(step => step.NodeId == request.NodeId);
        if (step == null || (request.Attempt.HasValue && request.Attempt != step.Attempt)) throw StateChanged();
        RequireOwnedTaskSession(db, user, step);
        return step;
    }

    private static void RequireOwnedTaskSession(ISqlSugarClient db, AuthenticatedUser user, Step step)
    {
        if ((step.ProjectId is long project && !new ProjectAccessService(db).CanAccess(user, project)) ||
            !db.Queryable<AiChatSession>().Any(session => session.Id == step.SessionId && session.UserId == user.Id &&
                !session.IsDeleted && !session.IsArchived && session.CodeProjectId == step.ProjectId))
            throw new CanvasCollaborationException("目标任务的会话或项目已不可访问。");
    }

    private static string StopTask(Step step, CanvasCollaborationAction request, string status)
    {
        if (request.Attempt == null || step.StopRequested || step.Status is not ("pending" or "running")) throw StateChanged();
        step.StopRequested = true;
        step.StopRequestedAt = DateTime.UtcNow;
        if (step.Status == "pending") step.Status = "stopped";
        return status;
    }

    private static AiChatSession NewLeadSession(string userId, Step step) =>
        NewExecutionSession(userId, step.ProjectId, step.Title, step.Agent, projectTaskId: null);

    private static string Retry(Plan plan, Step step, string status, string userId, out AiChatSession? leadSession)
    {
        if ((step.Status != "failed" && !(step.Status == "stopped" && step.StopRequested)) ||
            plan.Followups.Any(item => item.NodeId == step.NodeId && item.Status is "running" or "uncertain")) throw StateChanged();
        var previous = SnapshotAttempt(step);
        leadSession = plan.Scope == "lead" ? NewLeadSession(userId, step) : null;
        if (leadSession != null)
        {
            var replacement = step with { SessionId = leadSession.Id };
            plan.Steps[plan.Steps.IndexOf(step)] = replacement;
            step = replacement;
        }
        StartNewAttempt(step, previous);
        return status == "paused" ? status : "running";
    }

    private static AttemptRecord SnapshotAttempt(Step step) => new(step.CommandId, step.Status, step.Error, step.WriteArtifact,
        step.AnnouncementVersion, step.MessageId, step.SessionId, step.Agent, step.ModelId, step.WriteRepositoryId,
        Handoffs: step.Handoffs, Deliverables: step.Deliverables);

    private static void StartNewAttempt(Step step, AttemptRecord previous)
    {
        step.PreviousAttempts.Add(previous);
        step.CommandId = NewChatCommandId();
        step.Attempt++;
        step.Status = "pending";
        step.StopRequested = false;
        step.StopRequestedAt = null;
        step.DeliveryStage = null;
        step.MessageId = null;
        step.Error = null;
        step.WriteArtifact = null;
        step.AnnouncementVersion = null;
        step.GoalVersion = null;
        step.MaterialsVersion = null;
        step.Handoffs = null;
        step.AreaVersion = null;
        step.ReadAreaVersions = null;
        step.Deliverables = null;
        step.ReadyAt = null;
    }

    private static string[] ValidateDependencies(string nodeId, IReadOnlyList<string>? dependsOn, HashSet<string> nodes)
    {
        var sources = dependsOn ?? [];
        if (sources.Count >= MaxTasks || sources.Any(id => id == nodeId || !nodes.Contains(id)) || sources.Distinct().Count() != sources.Count)
            throw new CanvasCollaborationException("任务依赖只能引用本次分工的其他节点，请检查依赖设置。");
        return sources.ToArray();
    }

    private static void EnsureAcyclic(Dictionary<string, string[]> steps)
    {
        var visited = new HashSet<string>(StringComparer.Ordinal);
        while (visited.Count < steps.Count)
        {
            var ready = steps.Where(step => !visited.Contains(step.Key) && step.Value.All(visited.Contains)).ToArray();
            if (ready.Length == 0) throw new CanvasCollaborationException("参与节点的流程连线存在循环，请调整连线。");
            foreach (var step in ready) visited.Add(step.Key);
        }
    }

    private static CanvasCollaborationRun Existing(ISqlSugarClient db, AuthenticatedUser user, AiWorkCanvasCollaboration row, string fingerprint)
    {
        var plan = ReadPlan(row);
        if (plan.ApprovalHash != fingerprint) throw new CanvasCollaborationException("此批准编号已用于另一份分工。", conflict: true);
        return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
    }

    private static HashSet<long> AllowedDetailProjects(ISqlSugarClient db, AuthenticatedUser user, Plan plan) =>
        HasRestrictedDetails(plan) ? ActiveProjectIds(db, user) : [];

    private static bool HasRestrictedDetails(Plan plan) => plan.GoalRevision != null || plan.CurrentAnnouncement != null ||
        plan.AcceptanceReceipt != null || plan.Followups.Count != 0 || plan.AreaNotes.Count != 0 || plan.SourceRunId != null ||
        plan.Materials.Count != 0 || plan.MaterialsVersion > 1 || plan.SubtaskProposals.Count != 0 ||
        plan.Steps.Any(step => step.WriteArtifact != null || step.ExpectedDeliverable != null || step.Area != null || step.Deliverables is { Length: > 0 } ||
            step.PreviousAttempts.Count > 0 || step.Handoffs is { Length: > 0 });

    private static bool CanReadRunDetails(Plan plan, HashSet<long>? projects) =>
        plan.Steps.First().ProjectId is not long project || projects?.Contains(project) == true;

    private static HashSet<long> ActiveProjectIds(ISqlSugarClient db, AuthenticatedUser user)
    {
        var ids = new ProjectAccessService(db).GetAccessibleProjectIds(user);
        return db.Queryable<AiCodeProject>().Where(project => ids.Contains(project.Id) && !project.IsDeleted)
            .Select(project => project.Id).ToList().ToHashSet();
    }

    private static CanvasCollaborationRun ToDto(AiWorkCanvasCollaboration row, Plan plan, HashSet<long>? artifactProjects = null, CanvasPlanningLead? legacyLead = null) => new(row.Id, row.Version, row.Status,
        CanReadRunDetails(plan, artifactProjects) ? plan.GoalRevision?.Text ?? plan.Goal : plan.Goal,
        plan.Scope, row.CreatedAt, plan.Steps.Select(task => new CanvasCollaborationTask(task.NodeId, task.SessionId,
            task.Title, task.Agent, task.Status, task.Instruction, task.Dependencies, task.Error, task.Attempt, task.DeliveryStage,
            task.WriteRepositoryId, task.ProjectId is long project && artifactProjects?.Contains(project) == true ? task.WriteArtifact : null,
            task.AnnouncementVersion, task.StopRequested, task.PreviousAttempts.Count > 0 && CanReadRunDetails(plan, artifactProjects)
                ? task.PreviousAttempts.Select((attempt, index) => new CanvasTaskPreviousAttempt(index + 1, attempt.Status,
                    attempt.Agent, attempt.SessionId, attempt.Handoffs, attempt.Deliverables)).ToList() : null,
            task.ProjectId, task.GoalVersion, CanReadRunDetails(plan, artifactProjects)
                ? task.MaterialsVersion ?? (task.GoalVersion != null || task.DeliveryStage != null || task.Status is "running" or "completed" or "uncertain" or "failed" ? 1 : null)
                : null, CanReadRunDetails(plan, artifactProjects) ? task.Handoffs : null,
            CanReadRunDetails(plan, artifactProjects) ? task.Deliverables : null,
            CanReadRunDetails(plan, artifactProjects) ? task.ExpectedDeliverable : null,
            CanReadRunDetails(plan, artifactProjects) ? task.Area : null,
            CanReadRunDetails(plan, artifactProjects) ? task.AreaVersion : null,
            CanReadRunDetails(plan, artifactProjects) ? task.ReadAreas : null,
            CanReadRunDetails(plan, artifactProjects) ? LiveCommandId(task) : null)).ToList(),
        plan.SourceRunId, plan.Acceptance, CanReadRunDetails(plan, artifactProjects)
            ? plan.CurrentAnnouncement : null, CanReadRunDetails(plan, artifactProjects)
            ? plan.Followups.Select(item => new CanvasFollowup(item.Id, item.NodeId, item.Attempt, item.Mode, item.Text, item.Status,
                item.DeliveryStage, item.QueuePosition, item.Error)).ToList() : null,
        CanReadRunDetails(plan, artifactProjects) && plan.Materials.Count > 0
            ? plan.Materials.Where(item => item.Reference.ProjectId is not long source || artifactProjects?.Contains(source) == true)
                .Select(item => item with { Text = "" }).ToList()
            : null, plan.CreatedTaskNodes || plan.Steps.Any(step => step.ProjectTaskId != null), plan.AnnouncementLeadNodeId,
        plan.SubtaskProposals.Count > 0 && CanReadRunDetails(plan, artifactProjects)
            ? plan.SubtaskProposals.Select(proposal => new CanvasSubtaskProposal(proposal.Id, proposal.Title, proposal.Instruction, proposal.Status,
                proposal.SourceNodeId, proposal.SourceAttempt, proposal.ProjectId, proposal.ApprovedNodeId, proposal.ExpectedDeliverable)).ToList()
            : null, plan.DependencyLeadNodeId, plan.HasDependencyAdjustments, plan.GoalRevision?.Version ?? 1, plan.MaxParallelTasks,
        CanReadRunDetails(plan, artifactProjects) ? plan.MaterialsVersion : 1,
        CanReadRunDetails(plan, artifactProjects) ? plan.AcceptanceReceipt : null,
        plan.AreaNotes.Count > 0 && CanReadRunDetails(plan, artifactProjects) ? plan.AreaNotes : null,
        CanReadRunDetails(plan, artifactProjects) ? plan.PlanningLead ?? legacyLead : null);

    private static string Hash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
    private static string NewChatCommandId() => $"{ChatCommandStore.CanvasCollaborationCommandPrefix}{Guid.NewGuid():N}";
    private static CanvasCollaborationException StateChanged() => new("运行状态已变化，请刷新后再操作。", conflict: true);
    private static void EnsureCanvas(ISqlSugarClient db, string ownerId, string canvasId)
    {
        if (!CanvasAvailable(db, ownerId, canvasId)) throw new CanvasCollaborationException("当前画布不可访问。");
    }
}
