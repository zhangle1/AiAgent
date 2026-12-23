using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Chat;

internal static class ChatAttachmentPreparation
{
    internal static async Task ResolveAsync(AuthenticatedUser user, ChatCompleteRequest request,
        IChatImageAttachmentService images, IChatFileAttachmentService files, ICodexModelPolicyService models,
        IImageOcrPolicyService imagePolicy, CancellationToken cancellationToken, Knowledge.KnowledgeResourceService? books = null, bool originalFiles = false)
    {
        if (request.HasBookSelection)
            request.BookChapters = (books ?? throw new InvalidOperationException("知识目录服务不可用。"))
                .ResolveBookChapters(user, request, cancellationToken);
        var isCodex = string.Equals(request.Agent?.Trim(), "codex", StringComparison.OrdinalIgnoreCase);
        if (request.AttachmentIds.Count > 0)
        {
            if (!isCodex) throw new InvalidOperationException("Image attachments are currently supported only when Codex local agent is selected.");
            var model = models.ResolveModel(request.CodexModelId, request.CodexReasoningEffort);
            model.EnsureImageInputEnabled(imagePolicy.GetPolicy());
            var attachments = await images.ResolveLocalAttachmentsAsync(user, request.SessionId, request.AttachmentIds, cancellationToken);
            request.LocalImagePaths = attachments.Select(item => item.LocalPath).ToList();
        }
        if (request.DocumentAttachmentIds.Count > 0)
        {
            if (!isCodex) throw new InvalidOperationException("Document attachments are currently supported only when Codex local agent is selected.");
            var attachments = await files.ResolveLocalAttachmentsAsync(user, request.SessionId, request.DocumentAttachmentIds, cancellationToken);
            if (!originalFiles)
            {
                request.ServerAttachmentContext = await files.ExtractContextAsync(attachments, cancellationToken);
                return;
            }
            request.OriginalDocumentIds.Clear();
            request.OriginalDocumentContext = string.Empty;
            var extract = new List<ResolvedChatFileAttachment>();
            foreach (var item in attachments)
            {
                if (ChatOriginalFiles.PreferOriginal(Path.GetExtension(item.LocalPath)))
                    request.OriginalDocumentIds.Add(item.Attachment.Id);
                else extract.Add(item);
            }
            try
            {
                request.ServerAttachmentContext = await files.ExtractContextAsync(extract, cancellationToken);
            }
            catch (Exception ex) when (ChatOriginalFiles.ConversionFailed(ex, cancellationToken))
            {
                // Preserve the entire selection if the combined text conversion failed.
                request.ServerAttachmentContext = string.Empty;
                foreach (var item in extract) request.OriginalDocumentIds.Add(item.Attachment.Id);
            }
        }
    }
}
