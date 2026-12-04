using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.CodeRepository;
using AiAgent.Backend.Services.Git;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed class CanvasCollaborationWorkspaces(ISqlSugarClient database, IGitWorkspaceService git, IHostEnvironment host)
{
    private static readonly string Prefix = ChatCommandStore.CanvasCollaborationCommandPrefix;

    internal async Task PrepareAsync(string runId, AuthenticatedUser user, ChatCompleteRequest request, long repositoryId, CancellationToken token)
    {
        using var db = database.CopyNew();
        var projectId = request.CodeProjectId ?? throw new InvalidOperationException("隔离修改需要项目。");
        var commandId = request.CommandId!;
        var binding = new AiWorkCanvasWorkspace
        {
            CommandId = commandId, RunId = runId, UserId = user.Id, SessionId = request.SessionId!,
            ProjectId = projectId, RepositoryId = repositoryId, Fingerprint = ChatCommandStore.Fingerprint(request)
        };
        var repository = RequireAuthorizedBinding(db, binding, user);
        var destination = WorkspacePath(commandId);
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        binding.BaseHead = await git.PrepareCollaborationAsync(repository.RootPath, destination, token);
        token.ThrowIfCancellationRequested();
        // Ownership and stop state can change while Git is copying the source.
        _ = RequireAuthorizedBinding(db, binding, CurrentUser(db, user.Id));
        db.Insertable(binding).ExecuteCommand();
    }

    internal string? ResolveForExecution(ChatCompleteRequest request)
    {
        if (request.CommandId is not { } commandId || !commandId.StartsWith(Prefix, StringComparison.Ordinal)) return null;
        if (request.CodexSandboxMode != "workspace-write") return null;

        using var db = database.CopyNew();
        var binding = db.Queryable<AiWorkCanvasWorkspace>().InSingle(commandId)
            ?? throw new UnauthorizedAccessException("隔离工作区尚未准备完成。");
        if (binding.UserId != request.RuntimeUserId || binding.SessionId != request.SessionId || binding.ProjectId != request.CodeProjectId ||
            binding.Fingerprint != ChatCommandStore.Fingerprint(request) || request.Agent != "codex")
            throw new UnauthorizedAccessException("请求与已批准的隔离任务不一致。");
        _ = RequireAuthorizedBinding(db, binding, CurrentUser(db, binding.UserId));
        var directory = WorkspacePath(commandId);
        if (!Directory.Exists(RepositoryMaintenanceBuildService.SafePath(directory, ".git")))
            throw new InvalidOperationException("隔离工作区已不可用。");
        return directory;
    }

    internal async Task<CanvasWriteArtifact> InspectAsync(AuthenticatedUser user, string runId, string commandId, CancellationToken token)
    {
        using var db = database.CopyNew();
        var binding = db.Queryable<AiWorkCanvasWorkspace>().First(row => row.CommandId == commandId && row.RunId == runId && row.UserId == user.Id)
            ?? throw new InvalidOperationException("本次任务缺少隔离工作区记录。");
        if (!new ProjectAccessService(db).CanAccess(CurrentUser(db, user.Id), binding.ProjectId)) throw new UnauthorizedAccessException();
        var validation = await git.InspectCollaborationAsync(WorkspacePath(commandId), binding.BaseHead, token);
        return new(binding.RepositoryId, binding.BaseHead, validation.SnapshotSha256, validation.Files, validation.IsValid);
    }

    public async Task<GitWorkspaceDiff> PreviewAsync(AuthenticatedUser user, string canvasId, string runId, string nodeId, string file, CancellationToken token)
    {
        using var db = database.CopyNew();
        if (!CanvasCollaborationService.CanvasAvailable(db, user.Id, canvasId)) throw new CanvasCollaborationException("画布不可访问。");
        var run = db.Queryable<AiWorkCanvasCollaboration>().First(row => row.Id == runId && row.CanvasId == canvasId && row.UserId == user.Id);
        var step = run == null ? null : CanvasCollaborationService.ReadPlan(run).Steps.SingleOrDefault(item => item.NodeId == nodeId);
        if (step?.WriteArtifact is not { } artifact || step.ProjectId is not long projectId || !new ProjectAccessService(db).CanAccess(user, projectId) ||
            string.IsNullOrEmpty(file) || !artifact.Files.Contains(file, StringComparer.Ordinal))
            throw new CanvasCollaborationException("找不到当前任务的已登记变更文件。");
        var binding = RequireArtifactBinding(db, user.Id, runId, step, artifact);
        try { return await git.PreviewCollaborationFileAsync(WorkspacePath(binding.CommandId), artifact.BaseHead, artifact.SnapshotSha256, file, token); }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
        { throw new CanvasCollaborationException("无法读取此快照的差异，请核对隔离副本。", conflict: true); }
    }

    internal async Task<GitWorkspaceDiff> ReadReviewDiffAsync(AuthenticatedUser user, string runId, CanvasCollaborationService.Step source,
        int maxCharacters, CancellationToken token)
    {
        using var db = database.CopyNew();
        if (source.Status != "completed" || source.WriteArtifact is not { DiffValid: true } artifact || source.ProjectId is not long projectId ||
            !new ProjectAccessService(db).CanAccess(CurrentUser(db, user.Id), projectId))
            throw new CanvasCollaborationException("上游隔离快照不可访问。");
        var binding = RequireArtifactBinding(db, user.Id, runId, source, artifact);
        try
        {
            var diff = await git.PreviewCollaborationChangesAsync(WorkspacePath(binding.CommandId), artifact.BaseHead,
                artifact.SnapshotSha256, maxCharacters, token);
            diff.Content = RepositoryMaintenanceBuildService.Redact(diff.Content);
            return diff;
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
        { throw new CanvasCollaborationException("无法读取上游已登记的差异，请核对隔离快照后重试。", conflict: true); }
    }

    private static AiWorkCanvasWorkspace RequireArtifactBinding(ISqlSugarClient db, string userId, string runId,
        CanvasCollaborationService.Step step, CanvasWriteArtifact artifact)
    {
        var binding = db.Queryable<AiWorkCanvasWorkspace>().First(row => row.CommandId == step.CommandId && row.UserId == userId && row.RunId == runId);
        if (binding == null || binding.ProjectId != step.ProjectId || binding.SessionId != step.SessionId ||
            binding.RepositoryId != artifact.RepositoryId || binding.BaseHead != artifact.BaseHead)
            throw new CanvasCollaborationException("隔离副本已不可用。");
        return binding;
    }

    internal string WorkspacePath(string commandId)
    {
        if (!commandId.StartsWith(Prefix, StringComparison.Ordinal) || !Guid.TryParseExact(commandId[Prefix.Length..], "N", out _))
            throw new InvalidOperationException("隔离任务编号无效。");
        return RepositoryMaintenanceBuildService.SafePath(host.ContentRootPath, Path.Combine("data", "work-canvas-checkouts", commandId));
    }

    private static AiCodeRepository RequireAuthorizedBinding(ISqlSugarClient db, AiWorkCanvasWorkspace binding, AuthenticatedUser user)
    {
        var run = db.Queryable<AiWorkCanvasCollaboration>().First(row => row.Id == binding.RunId && row.UserId == binding.UserId);
        if (run?.Status is not ("running" or "paused") || !CanvasCollaborationService.CanvasAvailable(db, user.Id, run.CanvasId) ||
            !new ProjectAccessService(db).CanAccess(user, binding.ProjectId) ||
            !db.Queryable<AiChatSession>().Any(session => session.Id == binding.SessionId && session.UserId == user.Id && !session.IsDeleted &&
                !session.IsArchived && session.CodeProjectId == binding.ProjectId))
            throw new UnauthorizedAccessException("任务的会话或项目已不可用。");

        if (!CanvasCollaborationService.ReadPlan(run).Steps.Any(step => step.CommandId == binding.CommandId && step.Status == "running" &&
            step.SessionId == binding.SessionId && step.ProjectId == binding.ProjectId && step.Agent == "codex" && step.WriteRepositoryId == binding.RepositoryId))
            throw new UnauthorizedAccessException("当前尝试没有隔离写入权限。");

        return db.Queryable<AiCodeRepository>().First(repo => repo.Id == binding.RepositoryId && repo.ProjectId == binding.ProjectId && !repo.IsDeleted)
            ?? throw new UnauthorizedAccessException("已批准的仓库已不可用。");
    }

    internal static AuthenticatedUser CurrentUser(ISqlSugarClient db, string userId)
    {
        var account = db.Queryable<AiUser>().First(row => row.Id == userId && !row.IsDisabled) ?? throw new UnauthorizedAccessException();
        return new(account.Id, account.Username, account.Role, account.CanCommitCode, account.Alias);
    }
}
