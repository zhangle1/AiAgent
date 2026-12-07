using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.WorkCanvas;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/work-canvases")]
public sealed class WorkCanvasAppService : IDynamicApiController
{
    private readonly IHttpContextAccessor _http;
    private readonly IAuthService _auth;
    private readonly IWorkCanvasService _canvases;
    private readonly CanvasCollaborationService _collaboration;
    private readonly CanvasCollaborationWorkspaces _workspaces;
    private readonly CanvasCollaborationDelivery _delivery;
    private readonly ChatDeliveryService _chatDeliveries;
    private readonly CanvasCollaborationMaterials _materials;
    private readonly CanvasDispatchCapacity? _capacity;
    public WorkCanvasAppService(IHttpContextAccessor http, IAuthService auth, IWorkCanvasService canvases, CanvasCollaborationService collaboration,
        CanvasCollaborationWorkspaces workspaces, CanvasCollaborationDelivery delivery, ChatDeliveryService chatDeliveries, CanvasCollaborationMaterials materials,
        CanvasDispatchCapacity? capacity = null)
        => (_http, _auth, _canvases, _collaboration, _workspaces, _delivery, _chatDeliveries, _materials, _capacity) =
            (http, auth, canvases, collaboration, workspaces, delivery, chatDeliveries, materials, capacity);

    [HttpGet("")] public async Task<object> List(CancellationToken token) => new { canvases = _canvases.List(await User(token)) };
    [HttpPost("")] public async Task<WorkCanvasSnapshotDto> Create([FromBody] CreateWorkCanvasRequest request, CancellationToken token) => _canvases.Create(await User(token), request);
    [HttpGet("{canvasId}/snapshot")] public async Task<IActionResult> Get(string canvasId, CancellationToken token) => _canvases.Get(await User(token), canvasId) is { } value ? new OkObjectResult(value) : new NotFoundObjectResult(new { message = "工作画布不存在。" });
    [HttpPatch("{canvasId}")] public async Task<IActionResult> Update(string canvasId, [FromBody] UpdateWorkCanvasRequest request, CancellationToken token) => _canvases.Update(await User(token), canvasId, request) ? new OkObjectResult(new { ok = true }) : new BadRequestObjectResult(new { message = "工作画布不存在或参数无效。" });
    [HttpPost("{canvasId}/nodes")] public async Task<IActionResult> AddNode(string canvasId, [FromBody] AddWorkCanvasNodeRequest request, CancellationToken token) => _canvases.AddNode(await User(token), canvasId, request) is { } value ? new OkObjectResult(value) : new BadRequestObjectResult(new { message = "会话不存在、无权访问或画布无效。" });
    [HttpPatch("{canvasId}/nodes/{nodeId}")] public async Task<IActionResult> UpdateNode(string canvasId, string nodeId, [FromBody] UpdateWorkCanvasNodeRequest request, CancellationToken token) => _canvases.UpdateNode(await User(token), canvasId, nodeId, request) is { } value ? new OkObjectResult(value) : new BadRequestObjectResult(new { message = "节点不存在或无权访问。" });
    [HttpDelete("{canvasId}/nodes/{nodeId}")] public async Task<IActionResult> RemoveNode(string canvasId, string nodeId, CancellationToken token) => _canvases.RemoveNode(await User(token), canvasId, nodeId) ? new OkObjectResult(new { removed = true }) : new NotFoundObjectResult(new { message = "节点不存在。" });
    [HttpPatch("{canvasId}/layout")] public async Task<IActionResult> Layout(string canvasId, [FromBody] UpdateWorkCanvasLayoutRequest request, CancellationToken token) => _canvases.UpdateLayout(await User(token), canvasId, request) is { } version ? new OkObjectResult(new { version }) : new ConflictObjectResult(new { message = "画布已被更新，请刷新后重试。" });
    [HttpPost("{canvasId}/delivery-links")] public async Task<IActionResult> AddLink(string canvasId, [FromBody] CreateDeliveryLinkRequest request, CancellationToken token) => _canvases.AddLink(await User(token), canvasId, request) is { } value ? new OkObjectResult(value) : new BadRequestObjectResult(new { message = "无法建立投递关系，请检查两端会话。" });
    [HttpPost("{canvasId}/workflow-links")] public async Task<IActionResult> AddWorkflowLink(string canvasId, [FromBody] CreateWorkflowLinkRequest request, CancellationToken token) => _canvases.AddWorkflowLink(await User(token), canvasId, request) is { } value ? new OkObjectResult(value) : new BadRequestObjectResult(new { message = "无法建立流程关系，请检查两端节点。" });
    [HttpPost("{canvasId}/nodes/{nodeId}/execution")] public async Task<IActionResult> PrepareExecution(string canvasId, string nodeId, CancellationToken token) => _canvases.PrepareWorkflowExecution(await User(token), canvasId, nodeId) is { } value ? new OkObjectResult(value) : new BadRequestObjectResult(new { message = "节点或上游会话不存在，无法执行。" });
    [HttpPost("{canvasId}/workflow-runs/{runId}/nodes/{nodeId}/complete")] public async Task<IActionResult> CompleteWorkflowNode(string canvasId, string runId, string nodeId, [FromBody] CompleteWorkflowRunNodeRequest request, CancellationToken token) => _canvases.CompleteWorkflowRunNode(await User(token), canvasId, runId, nodeId, request) is { } value ? new OkObjectResult(new { executions = value }) : new BadRequestObjectResult(new { message = "流程运行不存在或节点状态已变化。" });
    [HttpPost("{canvasId}/nodes/{nodeId}/execution-completed")] public async Task<IActionResult> RegisterCompletedNode(string canvasId, string nodeId, CancellationToken token) => _canvases.RegisterCompletedWorkflowNode(await User(token), canvasId, nodeId) is { } value ? new OkObjectResult(new { executions = value }) : new BadRequestObjectResult(new { message = "节点不属于当前画布，无法触发下游流程。" });
    [HttpGet("{canvasId}/workflow-runs")] public async Task<IActionResult> WorkflowRuns(string canvasId, CancellationToken token) => _canvases.ListWorkflowRuns(await User(token), canvasId) is { } value ? new OkObjectResult(new { runs = value }) : new NotFoundObjectResult(new { message = "工作画布不存在。" });
    [HttpGet("{canvasId}/collaboration-runs")]
    public async Task<IActionResult> CollaborationRuns(string canvasId, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => new { runs = _collaboration.List(user, canvasId), capacity = _capacity?.ForUser(user.Id) });
    }

    [HttpGet("{canvasId}/collaboration-events")]
    public async Task<IActionResult> CollaborationEvents(string canvasId, CancellationToken token,
        [FromQuery] long after = 0, [FromQuery] int limit = 50, [FromQuery(Name = "run_id")] string? runId = null)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.ListEvents(user, canvasId, after, limit, runId));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/lead-draft")]
    public async Task<IActionResult> CollaborationLeadDraft(string canvasId, string runId, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.GetLeadDraft(user, canvasId, runId));
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/area-notes")]
    public async Task<IActionResult> AppendCollaborationAreaNote(string canvasId, string runId, [FromBody] CanvasAreaNoteRequest request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.AppendAreaNote(user, canvasId, runId, request));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/write-diff")]
    public async Task<IActionResult> CollaborationWriteDiff(string canvasId, string runId, string nodeId, [FromQuery] string path, CancellationToken token)
    {
        var user = await User(token);
        try { return new OkObjectResult(await _workspaces.PreviewAsync(user, canvasId, runId, nodeId, path, token)); }
        catch (CanvasCollaborationException exception) { return CollaborationError(exception); }
    }

    [HttpPost("{canvasId}/collaboration-task-draft")]
    public async Task<IActionResult> PreviewProjectTaskDraft(string canvasId, [FromBody] CanvasProjectTaskDraftRequest request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.PreviewProjectTaskDraft(user, canvasId, request));
    }

    [HttpPost("{canvasId}/collaboration-runs")]
    public async Task<IActionResult> ApproveCollaboration(string canvasId, [FromBody] CanvasCollaborationApproval request, CancellationToken token)
    {
        var user = await User(token);
        try { return new OkObjectResult(await _collaboration.ApproveAsync(user, canvasId, request, token)); }
        catch (CanvasCollaborationException error) { return CollaborationError(error); }
    }

    [HttpPost("{canvasId}/collaboration-materials/preview")]
    public async Task<IActionResult> PreviewCollaborationMaterial(string canvasId, [FromBody] CanvasMaterialReference request, CancellationToken token)
    {
        var user = await User(token);
        try { return new OkObjectResult(await _materials.PreviewAsync(user, canvasId, request, token)); }
        catch (CanvasCollaborationException error) { return CollaborationError(error); }
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/materials/{version}")]
    public async Task<IActionResult> ReadCollaborationMaterial(string canvasId, string runId, string version, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _materials.ReadFrozen(user, canvasId, runId, version));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/material-revisions/{version:int}")]
    public async Task<IActionResult> ReadCollaborationMaterialVersion(string canvasId, string runId, int version, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => new { materials = _materials.ListVersion(user, canvasId, runId, version) });
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/material-revisions")]
    public async Task<IActionResult> ReviseCollaborationMaterials(string canvasId, string runId, [FromBody] CanvasMaterialRevisionRequest request, CancellationToken token)
    {
        var user = await User(token);
        try { return new OkObjectResult(await _collaboration.ReviseMaterialsAsync(user, canvasId, runId, request, token)); }
        catch (CanvasCollaborationException error) { return CollaborationError(error); }
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/attempts/{attempt:int}/handoffs/{sourceNodeId}/reply")]
    public async Task<IActionResult> ReadCollaborationHandoffReply(string canvasId, string runId, string nodeId, int attempt,
        string sourceNodeId, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.ReadHandoffReply(user, canvasId, runId, nodeId, attempt, sourceNodeId));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/attempts/{attempt:int}/deliverables/{id}")]
    public async Task<IActionResult> ReadCollaborationDeliverable(string canvasId, string runId, string nodeId, int attempt,
        string id, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.ReadDeliverable(user, canvasId, runId, nodeId, attempt, id));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/attempts/{attempt:int}/output")]
    public async Task<IActionResult> CollaborationTaskOutput(string canvasId, string runId, string nodeId, int attempt,
        [FromQuery] long after, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.ObserveTask(user, canvasId, runId, nodeId, attempt, after));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/change-set")]
    public async Task<IActionResult> CollaborationChangeSet(string canvasId, string runId, string nodeId, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => new { delivery = _delivery.Get(user, canvasId, runId, nodeId) });
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/change-set")]
    public async Task<IActionResult> RegisterCollaborationChangeSet(string canvasId, string runId, string nodeId, CancellationToken token)
    {
        var user = await User(token);
        try { return new OkObjectResult(await _delivery.CreateAsync(user, canvasId, runId, nodeId, token)); }
        catch (CanvasCollaborationException exception) { return CollaborationError(exception); }
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/actions")]
    public async Task<IActionResult> ChangeCollaboration(string canvasId, string runId, [FromBody] CanvasCollaborationAction request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.Change(user, canvasId, runId, request));
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/announcements")]
    public async Task<IActionResult> PublishCollaborationAnnouncement(string canvasId, string runId, [FromBody] CanvasAnnouncementRequest request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.PublishAnnouncement(user, canvasId, runId, request));
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/goal-revisions")]
    public async Task<IActionResult> ReviseCollaborationGoal(string canvasId, string runId, [FromBody] CanvasGoalRevisionRequest request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.ReviseGoal(user, canvasId, runId, request));
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/reassignment")]
    public async Task<IActionResult> ReassignCollaborationTask(string canvasId, string runId, string nodeId,
        [FromBody] CanvasTaskReassignment request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.ReassignTask(user, canvasId, runId, nodeId, request));
    }

    [HttpGet("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/followup-options")]
    public async Task<IActionResult> FollowupOptions(string canvasId, string runId, string nodeId, CancellationToken token)
    {
        var user = await User(token);
        try { return new OkObjectResult(await _collaboration.GetFollowupOptionsAsync(user, canvasId, runId, nodeId, _chatDeliveries, token)); }
        catch (CanvasCollaborationException exception) { return CollaborationError(exception); }
        catch (UnauthorizedAccessException) { return new ForbidResult(); }
        catch (ChatDeliveryException error) { return new ConflictObjectResult(new { message = error.Message }); }
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/followups")]
    public async Task<IActionResult> SubmitFollowup(string canvasId, string runId, string nodeId, [FromBody] CanvasFollowupRequest request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.SubmitFollowup(user, canvasId, runId, nodeId, request));
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/nodes/{nodeId}/notes")]
    public async Task<IActionResult> PublishCanvasNote(string canvasId, string runId, string nodeId, [FromBody] CanvasNoteRequest request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.PublishNote(user, canvasId, runId, nodeId, request));
    }

    [HttpGet("{canvasId}/collaboration-notes")]
    public async Task<IActionResult> ListCanvasNotes(string canvasId, [FromQuery(Name = "project_id")] long? projectId, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => new { notes = _collaboration.ListNotes(user, canvasId, projectId) });
    }

    [HttpPost("{canvasId}/collaboration-runs/{runId}/subtask-proposals/{proposalId}/decision")]
    public async Task<IActionResult> DecideCanvasSubtask(string canvasId, string runId, string proposalId,
        [FromBody] CanvasSubtaskDecision request, CancellationToken token)
    {
        var user = await User(token);
        return CollaborationResult(() => _collaboration.DecideSubtask(user, canvasId, runId, proposalId, request));
    }

    private static IActionResult CollaborationResult(Func<object> action)
    {
        try { return new OkObjectResult(action()); }
        catch (CanvasCollaborationException exception) { return CollaborationError(exception); }
    }

    private static IActionResult CollaborationError(CanvasCollaborationException exception) => exception.IsConflict
        ? new ConflictObjectResult(new { message = exception.Message }) : new BadRequestObjectResult(new { message = exception.Message });
    [HttpDelete("{canvasId}/links/{linkId}")] public async Task<IActionResult> RemoveWorkflowLink(string canvasId, string linkId, CancellationToken token) => _canvases.RemoveLink(await User(token), canvasId, linkId) ? new OkObjectResult(new { removed = true }) : new NotFoundObjectResult(new { message = "流程关系不存在。" });
    [HttpDelete("{canvasId}/delivery-links/{linkId}")] public async Task<IActionResult> RemoveLink(string canvasId, string linkId, CancellationToken token) => _canvases.RemoveLink(await User(token), canvasId, linkId) ? new OkObjectResult(new { removed = true }) : new NotFoundObjectResult(new { message = "投递关系不存在。" });
    [HttpPost("deliveries")] public async Task<IActionResult> SendDelivery([FromBody] CreateCanvasDeliveryRequest request, CancellationToken token) => _canvases.SendDelivery(await User(token), request) is { } value ? new OkObjectResult(value) : new BadRequestObjectResult(new { message = "投递内容或目标无效。" });
    [HttpGet("sessions/{sessionId}/inbox")] public async Task<IActionResult> Inbox(string sessionId, CancellationToken token) => _canvases.Inbox(await User(token), sessionId) is { } value ? new OkObjectResult(new { deliveries = value }) : new NotFoundObjectResult(new { message = "会话不存在。" });
    [HttpPost("deliveries/{deliveryId}/decision")] public async Task<IActionResult> Decide(string deliveryId, [FromBody] DecideCanvasDeliveryRequest request, CancellationToken token) => _canvases.DecideDelivery(await User(token), deliveryId, request) ? new OkObjectResult(new { ok = true }) : new BadRequestObjectResult(new { message = "投递不存在或决定无效。" });
    private async Task<AuthenticatedUser> User(CancellationToken token) => await _auth.TryGetCurrentUserAsync(_http.HttpContext!, token) ?? throw new UnauthorizedAccessException();
}
