using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.Git;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.CodeRepository;
using AiAgent.Backend.Services.Git;
using Microsoft.AspNetCore.DataProtection;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed class CanvasCollaborationDelivery(ISqlSugarClient database, IGitWorkspaceService git,
    CanvasCollaborationWorkspaces workspaces, IHostEnvironment host, IDataProtectionProvider protection)
{
    internal const string Source = "work_canvas";
    private readonly IDataProtector protector = protection.CreateProtector("AiAgent.GitAccounts.AccessToken.v1");

    public CanvasDeliveryReceipt? Get(AuthenticatedUser user, string canvasId, string runId, string nodeId)
    {
        using var db = database.CopyNew();
        var (binding, _, _) = LoadAcceptedArtifact(db, user, canvasId, runId, nodeId);
        return binding.ChangeSetId is long id ? ReadReceipt(db, id) : null;
    }

    internal async Task<GitWorkspaceDiff> PreviewAsync(long id, AuthenticatedUser user, string file, CancellationToken token)
    {
        using var db = database.CopyNew();
        var set = db.Queryable<AiCodeChangeSet>().InSingle(id);
        if (set?.Source != Source || set.IsDeleted == true || set.ProjectId is not long projectId ||
            !new ProjectAccessService(db).CanAccess(user, projectId)) throw new UnauthorizedAccessException();
        var binding = db.Queryable<AiWorkCanvasWorkspace>().First(row => row.ChangeSetId == id && row.ProjectId == projectId);
        var item = db.Queryable<AiCodeChangeSetRepository>().First(row => row.ChangeSetId == id);
        if (binding?.DeliveryCheckoutId == null || binding.DeliveryCommit == null || item?.RepositoryId != binding.RepositoryId ||
            item.FilesJson == null || JsonSerializer.Deserialize<string[]>(item.FilesJson)?.Contains(file, StringComparer.Ordinal) != true)
            throw Changed();
        try { return await git.PreviewCanvasDeliveryFileAsync(DeliveryPath(binding.DeliveryCheckoutId), binding.BaseHead, binding.DeliveryCommit, file, token); }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException) { throw Changed(); }
    }

    public async Task<CanvasDeliveryReceipt> CreateAsync(AuthenticatedUser user, string canvasId, string runId, string nodeId, CancellationToken token)
    {
        using var db = database.CopyNew();
        user = CanvasCollaborationWorkspaces.CurrentUser(db, user.Id);
        var (binding, artifact, repository) = LoadAcceptedArtifact(db, user, canvasId, runId, nodeId);
        if (binding.ChangeSetId is long existing) return ReadReceipt(db, existing);

        var checkoutId = Guid.NewGuid().ToString("N");
        var destination = DeliveryPath(checkoutId);
        var branch = "canvas/" + checkoutId;
        const string message = "chore: deliver accepted work canvas changes";
        var recorded = false;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            var export = await git.CaptureCollaborationDeliveryAsync(workspaces.WorkspacePath(binding.CommandId),
                repository.RootPath, destination, binding.BaseHead, artifact.SnapshotSha256, message, token);
            var (latest, currentArtifact, currentRepository) = LoadAcceptedArtifact(db, CanvasCollaborationWorkspaces.CurrentUser(db, user.Id), canvasId, runId, nodeId);
            if (latest.ChangeSetId is long alreadyRegistered) return ReadReceipt(db, alreadyRegistered);
            if (latest.CommandId != binding.CommandId || currentArtifact.SnapshotSha256 != artifact.SnapshotSha256 || currentRepository.RootPath != repository.RootPath)
                throw Changed();
            token.ThrowIfCancellationRequested();
            db.Ado.BeginTran();
            try
            {
                var id = db.Insertable(new AiCodeChangeSet
                {
                    ProjectId = binding.ProjectId, UserId = user.Id, Source = Source, Status = "pending_approval", IsDeleted = false,
                    Title = "工作画布 · " + runId[..Math.Min(runId.Length, 8)], CommitMessage = message, ValidatedAt = DateTime.UtcNow,
                    Summary = $"已验收的隔离快照，共 {artifact.Files.Count} 个文件。目标分支 {branch}。"
                }).ExecuteReturnBigIdentity();
                db.Insertable(new AiCodeChangeSetRepository
                {
                    ChangeSetId = id, RepositoryId = repository.Id, RepositoryName = repository.Name,
                    DisplayName = repository.DisplayName[..Math.Min(repository.DisplayName.Length, 128)], Branch = branch,
                    SnapshotSha256 = artifact.SnapshotSha256, FilesJson = JsonSerializer.Serialize(artifact.Files),
                    ValidationJson = JsonSerializer.Serialize(export.Validation.Checks.Append(new GitDeliveryCheck("delivery_snapshot", true, "交付提交的文件范围和差异检查已通过。"))),
                    ValidationStatus = "passed", DeliveryStatus = "pending", UpdatedAt = DateTime.UtcNow
                }).ExecuteCommand();
                var linked = db.Updateable<AiWorkCanvasWorkspace>().Where(row => row.CommandId == binding.CommandId && row.ChangeSetId == null)
                    .SetColumns(row => new AiWorkCanvasWorkspace
                    {
                        ChangeSetId = id, DeliveryCheckoutId = checkoutId, DeliveryCommit = export.Commit, DeliveryRemoteFingerprint = export.RemoteFingerprint
                    }).ExecuteCommand();
                if (linked != 1) throw Changed();
                db.Ado.CommitTran();
                recorded = true;
                return new(id, binding.ProjectId, "pending_approval", branch, null);
            }
            catch
            {
                db.Ado.RollbackTran();
                throw;
            }
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            if (error is CanvasCollaborationException) throw;
            throw new CanvasCollaborationException(error is InvalidOperationException ? error.Message : "无法登记隔离交付快照。", conflict: true);
        }
        finally
        {
            if (!recorded) DeleteUnusedCheckout(destination);
        }
    }

    // The ordinary change-set endpoint owns approval and serializes delivery attempts by project.
    internal async Task DeliverAsync(long id, AuthenticatedUser actor, CancellationToken token)
    {
        using var db = database.CopyNew();
        var user = CanvasCollaborationWorkspaces.CurrentUser(db, actor.Id);
        var set = db.Queryable<AiCodeChangeSet>().InSingle(id);
        if (!user.CanCommitCode || set?.Source != Source || set.IsDeleted == true || set.ProjectId is not long projectId ||
            !new ProjectAccessService(db).CanAccess(user, projectId)) throw new UnauthorizedAccessException();
        if (set.Status == "delivered") return;
        if (set.Status is not ("approved" or "delivery_failed") || set.ApprovedBy == null) throw Changed();
        var binding = db.Queryable<AiWorkCanvasWorkspace>().First(row => row.ChangeSetId == id && row.ProjectId == projectId);
        var item = db.Queryable<AiCodeChangeSetRepository>().First(row => row.ChangeSetId == id);
        if (binding?.DeliveryCommit == null || binding.DeliveryCheckoutId == null || binding.DeliveryRemoteFingerprint == null ||
            item?.RepositoryId != binding.RepositoryId || item.Branch != "canvas/" + binding.DeliveryCheckoutId) throw Changed();
        var repository = RegisteredRepository(db, projectId, binding.RepositoryId);
        GitOperationResult result;
        try
        {
            result = await git.PushCollaborationDeliveryAsync(DeliveryPath(binding.DeliveryCheckoutId), repository.RootPath,
                binding.DeliveryRemoteFingerprint, item.Branch, binding.DeliveryCommit, token, provider => ResolveCredential(db, user, repository, provider));
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            result = new GitOperationResult { Ok = false, Output = error is InvalidOperationException ? error.Message : "无法访问登记的交付副本。" };
        }
        var delivered = result.Ok && result.CommitSha == binding.DeliveryCommit;
        var now = DateTime.UtcNow;
        var status = delivered ? "delivered" : "delivery_failed";
        db.Ado.BeginTran();
        try
        {
            var updated = db.Updateable<AiCodeChangeSet>().Where(row => row.Id == id && row.Status != "delivered")
                .SetColumns(row => new AiCodeChangeSet
                {
                    Status = status, ErrorSummary = delivered ? null : RepositoryMaintenanceBuildService.Redact(result.Output),
                    DeliveredAt = delivered ? now : null, UpdatedAt = now
                }).ExecuteCommand();
            if (updated == 1)
                db.Updateable<AiCodeChangeSetRepository>().Where(row => row.Id == item.Id).SetColumns(row => new AiCodeChangeSetRepository
                {
                    DeliveryStatus = delivered ? "delivered" : "failed", CommitSha = delivered ? result.CommitSha : null,
                    SafeOutput = RepositoryMaintenanceBuildService.Redact(result.Output), UpdatedAt = now
                }).ExecuteCommand();
            db.Ado.CommitTran();
        }
        catch
        {
            db.Ado.RollbackTran();
            throw;
        }
    }

    private static (AiWorkCanvasWorkspace Binding, CanvasWriteArtifact Artifact, AiCodeRepository Repository) LoadAcceptedArtifact(
        ISqlSugarClient db, AuthenticatedUser user, string canvasId, string runId, string nodeId)
    {
        if (!CanvasCollaborationService.CanvasAvailable(db, user.Id, canvasId)) throw Changed();
        var run = db.Queryable<AiWorkCanvasCollaboration>().First(row => row.Id == runId && row.CanvasId == canvasId && row.UserId == user.Id);
        if (run?.Status != "accepted") throw new CanvasCollaborationException("请先在协同运行中确认验收。", conflict: true);
        var step = CanvasCollaborationService.ReadPlan(run).Steps.SingleOrDefault(item => item.NodeId == nodeId);
        if (step is not { Status: "completed", WriteArtifact: { DiffValid: true } artifact, ProjectId: long projectId } ||
            artifact.Files.Count == 0 || !new ProjectAccessService(db).CanAccess(user, projectId)) throw Changed();
        var binding = db.Queryable<AiWorkCanvasWorkspace>().First(row => row.CommandId == step.CommandId && row.RunId == runId && row.UserId == user.Id);
        if (binding == null || binding.ProjectId != projectId || binding.RepositoryId != artifact.RepositoryId || binding.BaseHead != artifact.BaseHead)
            throw Changed();
        return (binding, artifact, RegisteredRepository(db, projectId, binding.RepositoryId));
    }

    private static CanvasDeliveryReceipt ReadReceipt(ISqlSugarClient db, long id)
    {
        var set = db.Queryable<AiCodeChangeSet>().InSingle(id);
        var item = db.Queryable<AiCodeChangeSetRepository>().First(row => row.ChangeSetId == id);
        if (set?.Source != Source || set.ProjectId is not long projectId || set.IsDeleted == true || item == null) throw Changed();
        return new(id, projectId, set.Status, item.Branch, set.Status == "delivered" && item.DeliveryStatus == "delivered" ? item.CommitSha : null);
    }

    private static AiCodeRepository RegisteredRepository(ISqlSugarClient db, long projectId, long repositoryId) =>
        db.Queryable<AiCodeRepository>().First(row => row.Id == repositoryId && row.ProjectId == projectId && !row.IsDeleted) ?? throw Changed();

    private GitWorkspaceCredential? ResolveCredential(ISqlSugarClient db, AuthenticatedUser user, AiCodeRepository repository, string provider)
    {
        var accounts = db.Queryable<AiGitAccount>().Where(row => row.UserId == user.Id && row.Provider == provider && row.IsActive && !row.IsDeleted);
        var account = repository.GitAccountId is long id ? accounts.Clone().First(row => row.Id == id) : null;
        account ??= accounts.OrderByDescending(row => row.UpdatedAt).First();
        if (account == null || string.IsNullOrWhiteSpace(account.AccessTokenProtected)) return null;
        try { return new(account.Username, protector.Unprotect(account.AccessTokenProtected)); }
        catch (System.Security.Cryptography.CryptographicException) { throw new InvalidOperationException("无法读取当前用户的 Git 凭据，请重新保存。"); }
    }

    private string DeliveryPath(string checkoutId)
    {
        if (!Guid.TryParseExact(checkoutId, "N", out _)) throw Changed();
        return RepositoryMaintenanceBuildService.SafePath(host.ContentRootPath, Path.Combine("data", "work-canvas-delivery", checkoutId));
    }

    private static void DeleteUnusedCheckout(string directory)
    {
        if (!Directory.Exists(directory)) return;
        try
        {
            if (OperatingSystem.IsWindows())
                foreach (var file in new DirectoryInfo(directory).EnumerateFiles("*", SearchOption.AllDirectories))
                    if (file.IsReadOnly) file.IsReadOnly = false;
            Directory.Delete(directory, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    private static CanvasCollaborationException Changed() => new("当前任务的已验收变更集不可用，请刷新后重试。", conflict: true);
}
