using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Services.Chat.Orchestration;

internal sealed class ChatTurnPreparation(IChatSessionService sessions, IChatImageAttachmentService images,
    IChatFileAttachmentService files, ICodexModelPolicyService models, IImageOcrPolicyService imagePolicy,
    IProjectReferenceContextService projects, IMarkdownDocumentReferenceContextService markdown,
    IProjectAgentMarkdownIndexContextService projectIndex, Knowledge.KnowledgeResourceService? books = null,
    CanvasCollaborationMaterials? canvasMaterials = null)
{
    internal Task ResolveAttachmentsAsync(AuthenticatedUser user, ChatCompleteRequest request, CancellationToken token) =>
        ChatAttachmentPreparation.ResolveAsync(user, request, images, files, models, imagePolicy, token, books, originalFiles: true);

    internal CanvasCollaborationMaterials.BoundMaterial? ResolveCanvasMaterials(AuthenticatedUser user, ChatCompleteRequest request) =>
        request.RecoverOnly ? null : canvasMaterials?.ResolveForExecution(user, request);

    internal async Task PrepareAndRecordUserMessageAsync(AuthenticatedUser user, ChatCompleteRequest request, CancellationToken token,
        CanvasCollaborationMaterials.BoundMaterial? frozen = null)
    {
        await ResolveAttachmentsAsync(user, request, token);
        await projects.ResolveAsync(user, request, token);
        await markdown.ResolveAsync(user, request, token);
        if (frozen != null)
            request.ServerMarkdownDocumentContext = string.Join("\n\n", new[] { request.ServerMarkdownDocumentContext, frozen.Context }
                .Where(value => !string.IsNullOrWhiteSpace(value)));
        await projectIndex.ResolveAsync(user, request, token);
        ChatSkillCatalog.Apply(request);
        await sessions.RecordUserMessageAsync(user, request, token);
    }
}
