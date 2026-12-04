using System.Security.Cryptography;
using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    public async Task<CanvasCollaborationRun> ReviseMaterialsAsync(AuthenticatedUser user, string canvasId, string runId,
        CanvasMaterialRevisionRequest request, CancellationToken token)
    {
        if (!Guid.TryParseExact(request.CommandId, "N", out var commandId) || request.MaterialsVersion < 1 ||
            request.Materials is null || request.Materials.Count > CanvasCollaborationMaterials.MaxMaterials)
            throw new CanvasCollaborationException("资料修订参数无效，一次最多选择八项资料。");

        var command = commandId.ToString("N");
        var fingerprint = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new { request.MaterialsVersion, request.Materials }, Json)));
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
                ?? throw new CanvasCollaborationException("协同运行不存在。");
            var plan = ReadPlan(row);
            var projects = ActiveProjectIds(db, user);
            if (plan.Scope == "lead" || !CanReadRunDetails(plan, projects))
                throw new CanvasCollaborationException("当前运行不可修改引用资料。");

            var prior = db.Queryable<AiWorkCanvasMaterialRevision>().First(item => item.RunId == runId && item.CommandId == command);
            if (prior != null)
            {
                if (prior.Fingerprint != fingerprint)
                    throw new CanvasCollaborationException("此命令编号已用于另一份资料修订。", conflict: true);
                if (prior.Version >= plan.MaterialsVersion) continue;
                return ToDto(row, plan, projects);
            }

            if (plan.MaterialsVersion != request.MaterialsVersion)
                throw new CanvasCollaborationException("运行资料已更新，请核对当前版本后再提交。", conflict: true);
            if (row.Status is not ("running" or "paused") || !plan.Steps.Any(step => step.Status == "pending"))
                throw new CanvasCollaborationException("只有运行中或已暂停的待领取任务可以采用新资料。", conflict: true);

            var source = materials ?? throw new CanvasCollaborationException("运行资料服务暂不可用。");
            var frozen = await source.FreezeAsync(db, user, canvasId, request.Materials, plan.Materials, token);
            if (frozen.Select(item => item.Reference).SequenceEqual(plan.Materials.Select(item => item.Reference)))
                return ToDto(row, plan, projects);

            var updated = plan with { Materials = frozen, MaterialsVersion = plan.MaterialsVersion + 1 };
            var previous = new AiWorkCanvasMaterialRevision
            {
                RunId = runId, Version = plan.MaterialsVersion, CommandId = command, Fingerprint = fingerprint,
                MaterialsJson = JsonSerializer.Serialize(plan.Materials, Json)
            };
            var entry = new AiWorkCanvasCollaborationEvent
            {
                Kind = "run_materials_revised", Status = "published", MaterialsVersion = updated.MaterialsVersion,
                MaterialsAuthor = string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias
            };
            token.ThrowIfCancellationRequested();
            if (SaveAndWake(db, row, updated, row.Status, entry, saveRelated: () =>
            {
                CanvasCollaborationMaterials.RequireRead(db, user, frozen);
                db.Insertable(previous).ExecuteCommand();
            })) return ToDto(row, updated, projects);
        }
        throw StateChanged();
    }
}
