using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.WorkCanvas;

public sealed record CanvasCollaborationApproval(
    [property: JsonPropertyName("command_id")] string CommandId,
    string Goal,
    string Scope,
    IReadOnlyList<CanvasTaskAssignment> Tasks,
    [property: JsonPropertyName("source_run_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SourceRunId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Acceptance = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasMaterialReference>? Materials = null,
    [property: JsonPropertyName("new_lead_project_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? NewLeadProjectId = null,
    [property: JsonPropertyName("announcement_lead_node_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AnnouncementLeadNodeId = null,
    [property: JsonPropertyName("dependency_lead_node_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? DependencyLeadNodeId = null,
    [property: JsonPropertyName("max_parallel_tasks"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MaxParallelTasks = null,
    [property: JsonPropertyName("area_files"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? AreaFiles = null);

public sealed record CanvasDispatchCapacityDto([property: JsonPropertyName("in_use")] int InUse,
    [property: JsonPropertyName("user_limit")] int UserLimit,
    [property: JsonPropertyName("codex_limit")] int CodexLimit,
    [property: JsonPropertyName("deepseek_limit")] int DeepSeekLimit,
    [property: JsonPropertyName("codex_chat_sessions")] int CodexChatSessions = 0,
    [property: JsonPropertyName("deepseek_chat_sessions")] int DeepSeekChatSessions = 0);

public sealed record CanvasMaterialReference(string Kind, string? Id = null,
    [property: JsonPropertyName("project_id")] long? ProjectId = null,
    [property: JsonPropertyName("repository_name")] string? RepositoryName = null,
    string? Path = null,
    [property: JsonPropertyName("snapshot_sha256")] string? SnapshotSha256 = null);

public sealed record CanvasMaterialSnapshot(CanvasMaterialReference Reference, string Title, string Source, string Text, bool Truncated,
    [property: JsonPropertyName("session_id")] string? SessionId = null);

public sealed record CanvasTaskAssignment(
    [property: JsonPropertyName("node_id")] string NodeId,
    string Instruction,
    [property: JsonPropertyName("depends_on"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? DependsOn = null,
    [property: JsonPropertyName("write_repository_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? WriteRepositoryId = null,
    [property: JsonPropertyName("project_task_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? ProjectTaskId = null,
    [property: JsonPropertyName("task_snapshot_sha256"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TaskSnapshotSha256 = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Title = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Agent = null,
    [property: JsonPropertyName("expected_deliverable"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExpectedDeliverable = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Area = null,
    [property: JsonPropertyName("read_areas"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? ReadAreas = null);

public sealed record CanvasProjectTaskDraftRequest([property: JsonPropertyName("task_ids")] IReadOnlyList<long> TaskIds);

public sealed record CanvasProjectTaskDraft([property: JsonPropertyName("project_id")] long ProjectId, string Goal,
    IReadOnlyList<CanvasProjectTaskDraftItem> Tasks);

public sealed record CanvasProjectTaskDraftItem([property: JsonPropertyName("node_id")] string NodeId,
    [property: JsonPropertyName("project_task_id")] long ProjectTaskId, string Title, string Instruction,
    [property: JsonPropertyName("task_snapshot_sha256")] string TaskSnapshotSha256);

public sealed record CanvasLeadDraft(
    [property: JsonPropertyName("source_run_id")] string SourceRunId,
    string Goal,
    IReadOnlyList<CanvasTaskAssignment> Tasks,
    string? Acceptance, IReadOnlyList<CanvasMaterialSnapshot>? Materials = null,
    [property: JsonPropertyName("new_tasks_project_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? NewTasksProjectId = null);

public sealed record CanvasCollaborationAction(int Version, string Action,
    [property: JsonPropertyName("node_id")] string? NodeId, int? Attempt = null,
    [property: JsonPropertyName("acceptance_comment")] string? AcceptanceComment = null);

public sealed record CanvasAcceptanceReceipt(string Author,
    [property: JsonPropertyName("accepted_at")] DateTime AcceptedAt, string? Comment);

public sealed record CanvasTaskReassignment(
    [property: JsonPropertyName("command_id")] string CommandId, int Attempt, string Agent,
    [property: JsonPropertyName("write_repository_id")] long? WriteRepositoryId = null);

public sealed record CanvasTaskPreviousAttempt(int Attempt, string Status, string? Agent,
    [property: JsonPropertyName("session_id")] string? SessionId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasTaskHandoff>? Handoffs = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasTaskDeliverable>? Deliverables = null);

public sealed record CanvasTaskHandoff(
    [property: JsonPropertyName("node_id")] string NodeId,
    [property: JsonPropertyName("session_id")] string SessionId,
    string Title, int Attempt,
    [property: JsonPropertyName("command_id")] string CommandId,
    [property: JsonPropertyName("message_id")] long? MessageId,
    [property: JsonPropertyName("snapshot_sha256")] string? SnapshotSha256,
    [property: JsonPropertyName("includes_diff")] bool IncludesDiff)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<CanvasTaskDeliverable>? Deliverables { get; init; }
    [JsonPropertyName("expected_deliverable"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExpectedDeliverable { get; init; }
    [JsonPropertyName("shared_area"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SharedArea { get; init; }
}

public sealed record CanvasHandoffReply(string Output, bool Truncated);

public sealed record CanvasTaskDeliverable(string Id, string Title, string Kind,
    [property: JsonPropertyName("content_sha256")] string ContentSha256, bool Truncated);

public sealed record CanvasTaskDeliverableContent(string Markdown);

public sealed record CanvasTaskOutputEvent(long Sequence, string Kind, string? Text, bool Truncated = false);

public sealed record CanvasTaskObservation(IReadOnlyList<CanvasTaskOutputEvent> Events,
    [property: JsonPropertyName("next_after")] long NextAfter,
    [property: JsonPropertyName("has_more")] bool HasMore, bool Watching, string Status);

public sealed record CanvasAreaNoteRequest([property: JsonPropertyName("command_id")] string CommandId, string Area, string Text,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? File = null,
    [property: JsonPropertyName("task_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TaskId = null);

public sealed record CanvasAreaNote(string Id, string Area, int Version, string Text, string Author,
    [property: JsonPropertyName("published_at")] DateTime PublishedAt,
    [property: JsonPropertyName("source_node_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SourceNodeId = null,
    [property: JsonPropertyName("source_attempt"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? SourceAttempt = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? File = null,
    [property: JsonPropertyName("is_deliverable"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool IsDeliverable = false);

public sealed record CanvasPlanningLead([property: JsonPropertyName("run_id")] string RunId, CanvasCollaborationTask Task);

public sealed record CanvasAnnouncementRequest(
    [property: JsonPropertyName("command_id")] string CommandId, string Text);

public sealed record CanvasGoalRevisionRequest([property: JsonPropertyName("command_id")] string CommandId,
    [property: JsonPropertyName("goal_version")] int GoalVersion, string Text);

public sealed record CanvasGoalRevision(int Version, string Text, string Author);

public sealed record CanvasMaterialRevisionRequest([property: JsonPropertyName("command_id")] string CommandId,
    [property: JsonPropertyName("materials_version")] int MaterialsVersion, IReadOnlyList<CanvasMaterialReference> Materials);

public sealed record CanvasAnnouncement(int Version, string Text, string Author,
    [property: JsonPropertyName("published_at")] DateTime PublishedAt,
    [property: JsonPropertyName("source_agent"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SourceAgent = null);

public sealed record CanvasNoteRequest([property: JsonPropertyName("command_id")] string CommandId, int Attempt, string Kind,
    string? Text, [property: JsonPropertyName("from_reply")] bool FromReply = false);

public sealed record CanvasCollaborationNote(string Id, string Kind, string Text, string Author,
    [property: JsonPropertyName("source_agent")] string? SourceAgent,
    [property: JsonPropertyName("authored_by_agent"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool AuthoredByAgent = false);

public sealed record CanvasNoteSummary(string Id, string Kind, string Author, long Sequence, string Excerpt,
    [property: JsonPropertyName("node_title")] string NodeTitle, [property: JsonPropertyName("project_id")] long? ProjectId);

public sealed record CanvasSubtaskProposal(string Id, string Title, string Instruction, string Status,
    [property: JsonPropertyName("source_node_id")] string SourceNodeId,
    [property: JsonPropertyName("source_attempt")] int SourceAttempt,
    [property: JsonPropertyName("project_id")] long ProjectId,
    [property: JsonPropertyName("approved_node_id")] string? ApprovedNodeId,
    [property: JsonPropertyName("expected_deliverable"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExpectedDeliverable = null);

public sealed record CanvasSubtaskDecision([property: JsonPropertyName("command_id")] string CommandId, string Action,
    string? Title = null, string? Instruction = null, string? Agent = null,
    [property: JsonPropertyName("depends_on")] IReadOnlyList<string>? DependsOn = null,
    [property: JsonPropertyName("write_repository_id")] long? WriteRepositoryId = null,
    [property: JsonPropertyName("expected_deliverable"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExpectedDeliverable = null);

public sealed record CanvasFollowupRequest(
    [property: JsonPropertyName("command_id")] string CommandId, int Attempt, string Mode, string Text);

public sealed record CanvasFollowupOptions(int Attempt,
    [property: JsonPropertyName("can_steer")] bool CanSteer);

public sealed record CanvasFollowup(string Id,
    [property: JsonPropertyName("node_id")] string NodeId, int Attempt, string Mode, string Text, string Status,
    [property: JsonPropertyName("delivery_stage")] string? DeliveryStage,
    [property: JsonPropertyName("queue_position")] long? QueuePosition,
    string? Error);

public sealed record CanvasCollaborationRun(string Id, int Version, string Status, string Goal, string Scope,
    [property: JsonPropertyName("created_at")] DateTime CreatedAt,
    IReadOnlyList<CanvasCollaborationTask> Tasks,
    [property: JsonPropertyName("source_run_id")] string? SourceRunId = null,
    string? Acceptance = null,
    [property: JsonPropertyName("current_announcement")] CanvasAnnouncement? CurrentAnnouncement = null,
    IReadOnlyList<CanvasFollowup>? Followups = null,
    IReadOnlyList<CanvasMaterialSnapshot>? Materials = null,
    [property: JsonPropertyName("created_task_nodes"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CreatedTaskNodes = false,
    [property: JsonPropertyName("announcement_lead_node_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AnnouncementLeadNodeId = null,
    [property: JsonPropertyName("subtask_proposals"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasSubtaskProposal>? SubtaskProposals = null,
    [property: JsonPropertyName("dependency_lead_node_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? DependencyLeadNodeId = null,
    [property: JsonPropertyName("has_dependency_adjustments"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool HasDependencyAdjustments = false,
    [property: JsonPropertyName("goal_version")] int GoalVersion = 1,
    [property: JsonPropertyName("max_parallel_tasks")] int MaxParallelTasks = 10,
    [property: JsonPropertyName("materials_version")] int MaterialsVersion = 1,
    [property: JsonPropertyName("acceptance_receipt"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CanvasAcceptanceReceipt? AcceptanceReceipt = null,
    [property: JsonPropertyName("area_notes"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasAreaNote>? AreaNotes = null,
    [property: JsonPropertyName("planning_lead"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CanvasPlanningLead? PlanningLead = null);

public sealed record CanvasCollaborationTask(
    [property: JsonPropertyName("node_id")] string NodeId,
    [property: JsonPropertyName("session_id")] string SessionId,
    string Title, string Agent, string Status, string Instruction,
    [property: JsonPropertyName("depends_on")] IReadOnlyList<string> DependsOn,
    string? Error, int Attempt,
    [property: JsonPropertyName("delivery_stage")] string? DeliveryStage = null,
    [property: JsonPropertyName("write_repository_id")] long? WriteRepositoryId = null,
    [property: JsonPropertyName("write_artifact")] CanvasWriteArtifact? WriteArtifact = null,
    [property: JsonPropertyName("announcement_version")] int? AnnouncementVersion = null,
    [property: JsonPropertyName("stop_requested"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool StopRequested = false,
    [property: JsonPropertyName("previous_attempts"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasTaskPreviousAttempt>? PreviousAttempts = null,
    [property: JsonPropertyName("project_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? ProjectId = null,
    [property: JsonPropertyName("goal_version"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? GoalVersion = null,
    [property: JsonPropertyName("materials_version"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MaterialsVersion = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasTaskHandoff>? Handoffs = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<CanvasTaskDeliverable>? Deliverables = null,
    [property: JsonPropertyName("expected_deliverable"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExpectedDeliverable = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Area = null,
    [property: JsonPropertyName("area_version"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? AreaVersion = null,
    [property: JsonPropertyName("read_areas"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? ReadAreas = null,
    [property: JsonPropertyName("live_command_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? LiveCommandId = null);

public sealed record CanvasWriteArtifact(
    [property: JsonPropertyName("repository_id")] long RepositoryId,
    [property: JsonPropertyName("base_head")] string BaseHead,
    [property: JsonPropertyName("snapshot_sha256")] string SnapshotSha256,
    IReadOnlyList<string> Files,
    [property: JsonPropertyName("diff_valid")] bool DiffValid);

public sealed record CanvasDeliveryReceipt(
    [property: JsonPropertyName("change_set_id")] long ChangeSetId,
    [property: JsonPropertyName("project_id")] long ProjectId,
    string? Status,
    string? Branch,
    [property: JsonPropertyName("commit_sha")] string? CommitSha);

public sealed record CanvasCollaborationEventPage(
    IReadOnlyList<CanvasCollaborationEvent> Events,
    [property: JsonPropertyName("next_after")] long NextAfter,
    [property: JsonPropertyName("has_more")] bool HasMore);

public sealed record CanvasCollaborationEvent(long Sequence, string Kind, string Status,
    [property: JsonPropertyName("run_id")] string RunId,
    [property: JsonPropertyName("run_version")] int RunVersion,
    [property: JsonPropertyName("node_id")] string? NodeId,
    [property: JsonPropertyName("node_title")] string? NodeTitle,
    int? Attempt,
    [property: JsonPropertyName("occurred_at")] DateTime OccurredAt,
    [property: JsonPropertyName("announcement_version")] int? AnnouncementVersion = null,
    CanvasAnnouncement? Announcement = null,
    [property: JsonPropertyName("followup_id")] string? FollowupId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CanvasCollaborationNote? Note = null,
    [property: JsonPropertyName("subtask_proposal_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SubtaskProposalId = null,
    [property: JsonPropertyName("dependency_change"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CanvasDependencyChange? DependencyChange = null,
    [property: JsonPropertyName("goal_version"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? GoalVersion = null,
    [property: JsonPropertyName("goal_revision"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CanvasGoalRevision? GoalRevision = null,
    [property: JsonPropertyName("materials_version"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MaterialsVersion = null,
    [property: JsonPropertyName("materials_author"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? MaterialsAuthor = null,
    [property: JsonPropertyName("handoff_count"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? HandoffCount = null,
    [property: JsonPropertyName("acceptance_receipt"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CanvasAcceptanceReceipt? AcceptanceReceipt = null);

public sealed record CanvasDependencyChange([property: JsonPropertyName("lead_node_id")] string LeadNodeId,
    [property: JsonPropertyName("lead_title")] string LeadTitle, [property: JsonPropertyName("lead_attempt")] int LeadAttempt,
    IReadOnlyList<CanvasDependencyNode> Added, string? Reason = null);

public sealed record CanvasDependencyNode([property: JsonPropertyName("node_id")] string NodeId, string Title);
