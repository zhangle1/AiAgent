using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Services.Chat.Orchestration;

internal sealed class ChatTurnPreparation(IChatSessionService sessions, IChatImageAttachmentService images,
    IChatFileAttachmentService files, ICodexModelPolicyService models, IImageOcrPolicyService imagePolicy,
    IProjectReferenceContextService projects, IMarkdownDocumentReferenceContextService markdown,
    IProjectAgentMarkdownIndexContextService projectIndex, Knowledge.KnowledgeResourceService? books = null,
    CanvasCollaborationMaterials? canvasMaterials = null, Reading.ReadingStore? reading = null)
{
    internal async Task ResolveAttachmentsAsync(AuthenticatedUser user, ChatCompleteRequest request, CancellationToken token)
    {
        await Reading.ReadingSession.PrepareAsync(reading, user, request, token);
        await ChatAttachmentPreparation.ResolveAsync(user, request, images, files, models, imagePolicy, token, books, originalFiles: true);
    }

    internal CanvasCollaborationMaterials.BoundMaterial? ResolveCanvasMaterials(AuthenticatedUser user, ChatCompleteRequest request) =>
        request.RecoverOnly ? null : canvasMaterials?.ResolveForExecution(user, request);

    internal async Task PrepareAndRecordUserMessageAsync(AuthenticatedUser user, ChatCompleteRequest request, CancellationToken token,
        CanvasCollaborationMaterials.BoundMaterial? frozen = null)
    {
        await ResolveAttachmentsAsync(user, request, token);
        if (!Reading.ReadingSession.IsCasual(request))
        {
            await projects.ResolveAsync(user, request, token);
            await markdown.ResolveAsync(user, request, token);
            if (frozen != null)
                request.ServerMarkdownDocumentContext = string.Join("\n\n", new[] { request.ServerMarkdownDocumentContext, frozen.Context }
                    .Where(value => !string.IsNullOrWhiteSpace(value)));
            await projectIndex.ResolveAsync(user, request, token);
        }
        if (reading != null && Reading.ReadingSession.IsReading(request.SessionId))
            request.ServerReadingContext = await Reading.ReadingContext.BuildAsync(reading, sessions, user, request, token);
        ChatSkillCatalog.Apply(request);
        await sessions.RecordUserMessageAsync(user, request, token);
    }
}
