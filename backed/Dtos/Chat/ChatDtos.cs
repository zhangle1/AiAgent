using AiAgent.Backend.Dtos.Knowledge;
using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.Chat;

/// <summary>
/// 聊天请求，承载用户消息、知识库选择和模型选择。
/// </summary>
public sealed class ChatCompleteRequest
{
    [JsonIgnore] internal long? SavedAssistantMessageId { get; set; }
    [JsonIgnore] internal bool IsBotTurn { get; set; }
    [JsonPropertyName("prompt_suggestions")] public bool PromptSuggestions { get; set; }
    [JsonIgnore] internal Func<CancellationToken, Task<string?>>? SamplePrompt { get; set; }
    [JsonPropertyName("delivery_intent")] public string? DeliveryIntent { get; set; }
    [JsonPropertyName("resume_queued")] public bool ResumeQueued { get; set; }
    [JsonIgnore] internal bool CanvasQueuedRecovery { get; set; }
    [JsonIgnore] internal List<Services.Chat.CodexBookChapter> BookChapters { get; set; } = [];
    [JsonIgnore] internal string? BookDirectory { get; set; }
    internal bool HasBookSelection => string.Equals(Agent?.Trim(), "codex", StringComparison.OrdinalIgnoreCase)
        && (KnowledgeScopeUris?.Any(uri => !string.IsNullOrWhiteSpace(uri)) == true || !string.IsNullOrWhiteSpace(KnowledgeScopeUri));

    [JsonIgnore] public Services.Chat.CodexTurnControl? TurnControl { get; set; }
    [JsonIgnore] public Services.Chat.CodexConversationContext? ConversationContext { get; set; }
    [JsonPropertyName("command_id")]
    public string? CommandId { get; set; }
    [JsonPropertyName("recover_only")]
    public bool RecoverOnly { get; set; }
    [JsonPropertyName("goal")]
    public ChatGoalRequest? Goal { get; set; }
    [JsonIgnore]
    public ChatGoalState? GoalRuntime { get; set; }
    [JsonIgnore]
    public Action<ChatGoalState>? SaveGoal { get; set; }

    [JsonPropertyName("skill_invocation")]
    public AiAgent.Backend.Services.Chat.ChatSkillReference? SkillInvocation { get; set; }

    [JsonPropertyName("skill_invocations")]
    public List<AiAgent.Backend.Services.Chat.ChatSkillReference> SkillInvocations { get; set; } = [];

    [JsonIgnore]
    public System.Text.Json.JsonElement? ResolvedSkillSnapshot { get; set; }

    [JsonIgnore]
    public List<System.Text.Json.JsonElement> ResolvedSkillSnapshots { get; set; } = [];

    [JsonPropertyName("debug_trace")]
    public bool DebugTrace { get; set; }

    [JsonPropertyName("trace_id")]
    public string? TraceId { get; set; }

    [JsonPropertyName("session_id")]
    public string? SessionId { get; set; }

    /// <summary>
    /// 用户本轮输入。
    /// </summary>
    [JsonPropertyName("message")]
    public string Message { get; set; } = string.Empty;

    /// <summary>
    /// 可选知识库名称；传入后会先检索知识库，再交给 LLM 生成回答。
    /// </summary>
    [JsonPropertyName("knowledge_base_name")]
    public string? KnowledgeBaseName { get; set; }

    /// <summary>
    /// All knowledge bases selected for the current turn. The legacy single-name field remains supported.
    /// </summary>
    [JsonPropertyName("knowledge_base_names")]
    public List<string> KnowledgeBaseNames { get; set; } = [];

    /// <summary>
    /// Optional folder or source file URI inside the knowledge resource tree. Empty keeps the
    /// legacy whole-knowledge-base retrieval behavior.
    /// </summary>
    [JsonPropertyName("knowledge_scope_uri")]
    public string? KnowledgeScopeUri { get; set; }

    /// <summary>Optional folder/file URI list. Retrieval uses the union of selected source documents.</summary>
    [JsonPropertyName("knowledge_scope_uris")]
    public List<string> KnowledgeScopeUris { get; set; } = [];

    /// <summary>
    /// Code repositories selected as the current chat context. Source inspection tools consume this field in later phases.
    /// </summary>
    [JsonPropertyName("code_repository_names")]
    public List<string> CodeRepositoryNames { get; set; } = [];

    /// <summary>
    /// Selected code project. Its registered repositories become this chat's code context.
    /// </summary>
    [JsonPropertyName("code_project_id")]
    public long? CodeProjectId { get; set; }

    /// <summary>
    /// Cross-project references selected in the chat composer. The server verifies every id against
    /// the authenticated user's current access before supplying any project context to a model.
    /// </summary>
    [JsonPropertyName("project_references")]
    public List<ChatProjectReferenceRequest> ProjectReferences { get; set; } = [];

    [JsonPropertyName("markdown_document_references")]
    public List<ChatMarkdownDocumentReferenceRequest> MarkdownDocumentReferences { get; set; } = [];

    /// <summary>
    /// Optional constrained dashboard workspace for agent file-write tools.
    /// </summary>
    [JsonPropertyName("dashboard_application_id")]
    public string? DashboardApplicationId { get; set; }

    [JsonPropertyName("dashboard_file_path")]
    public string? DashboardFilePath { get; set; }

    [JsonPropertyName("dashboard_workspace_revision")]
    public string? DashboardWorkspaceRevision { get; set; }

    /// <summary>
    /// 可选 LLM 模型配置 Id；为空时使用设置中的激活模型。
    /// </summary>
    [JsonPropertyName("model_id")]
    public string? ModelId { get; set; }

    /// <summary>
    /// Administrator-controlled model selection for a Codex local-agent turn. This is separate from the built-in LLM model id.
    /// </summary>
    [JsonPropertyName("codex_model_id")]
    public string? CodexModelId { get; set; }

    /// <summary>Reasoning effort for the selected Codex app-server model.</summary>
    [JsonPropertyName("codex_reasoning_effort")]
    public string? CodexReasoningEffort { get; set; }

    [JsonPropertyName("codex_fast_mode")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? CodexFastMode { get; set; }

    /// <summary>Execution permission mode for the local Codex CLI.</summary>
    [JsonPropertyName("codex_sandbox_mode")]
    public string? CodexSandboxMode { get; set; }

    /// <summary>
    /// 检索返回的引用片段数量。
    /// </summary>
    [JsonPropertyName("top_k")]
    public int TopK { get; set; } = 5;

    /// <summary>
    /// 前端选择的聊天模式，当前先用于记录和后续扩展。
    /// </summary>
    [JsonPropertyName("mode")]
    public string Mode { get; set; } = "chat";

    /// <summary>
    /// Optional external agent that takes over this turn. The first supported value is codex.
    /// </summary>
    [JsonPropertyName("agent")]
    public string? Agent { get; set; }

    /// <summary>
    /// Uploaded image attachment identifiers. They are resolved to server-owned local paths only for a Codex turn.
    /// </summary>
    [JsonPropertyName("attachment_ids")]
    public List<string> AttachmentIds { get; set; } = [];

    /// <summary>
    /// Uploaded non-image attachment identifiers. They are resolved to server-owned paths only while
    /// the server extracts a bounded text representation for a Codex turn.
    /// </summary>
    [JsonPropertyName("document_attachment_ids")]
    public List<string> DocumentAttachmentIds { get; set; } = [];

    /// <summary>
    /// Opaque browser-tab runtime identifier used only to retain a user's local Codex CLI lease.
    /// It is not a device fingerprint and is regenerated when the tab storage is cleared.
    /// </summary>
    [JsonPropertyName("client_runtime_id")]
    public string? ClientRuntimeId { get; set; }

    /// <summary>
    /// Authenticated user identity copied by the server after request authentication. Never accepted from the browser.
    /// </summary>
    [JsonIgnore]
    public string? RuntimeUserId { get; set; }

    [JsonIgnore]
    internal bool TransportHeartbeat { get; set; }

    /// <summary>
    /// Authenticated user's account name copied by the server for Git commit guidance. Never accepted from the browser.
    /// </summary>
    [JsonIgnore]
    public string? RuntimeUsername { get; set; }

    [JsonIgnore]
    public string? CodexDiagnosticId { get; set; }

    /// <summary>Server-owned isolated maintenance workspace; never accepted from HTTP JSON.</summary>
    [JsonIgnore]
    public string? MaintenanceWorkspacePath { get; set; }

    [JsonIgnore]
    internal string? CanvasSteerTargetCommandId { get; set; }

    /// <summary>
    /// Server-only resolved image paths. This field must never be accepted from or returned to the browser.
    /// </summary>
    [JsonIgnore]
    public List<string> LocalImagePaths { get; set; } = [];

    /// <summary>
    /// Server-only text extracted from validated document attachments. Browser input must never
    /// populate this value, and raw attachment paths are never persisted in it.
    /// </summary>
    [JsonIgnore]
    public string ServerAttachmentContext { get; set; } = string.Empty;

    [JsonIgnore]
    internal string ServerReadingContext { get; set; } = string.Empty;

    // Rebuilt from authorized attachment IDs for every delivery, including retries.
    [JsonIgnore]
    internal HashSet<string> OriginalDocumentIds { get; } = new(StringComparer.Ordinal);

    [JsonIgnore]
    internal string OriginalDocumentContext { get; set; } = string.Empty;

    /// <summary>
    /// Server-only OCR results for third-party Codex profiles. Browser input must never populate this collection.
    /// </summary>
    [JsonIgnore]
    public List<ChatImageOcrResult> ImageOcrResults { get; set; } = [];

    /// <summary>
    /// Server-built, permission-filtered memory packet. It is never accepted from or returned to the browser.
    /// </summary>
    [JsonIgnore]
    public string ServerMemoryContext { get; set; } = string.Empty;

    /// <summary>
    /// Server-built context for verified cross-project references. Browser input can never set it.
    /// </summary>
    [JsonIgnore]
    public string ServerProjectReferenceContext { get; set; } = string.Empty;

    /// <summary>
    /// Server-normalized user message for model input. The persisted/displayed message remains untouched.
    /// </summary>
    [JsonIgnore]
    public string ServerPromptMessage { get; set; } = string.Empty;

    [JsonIgnore]
    public string ServerMarkdownDocumentContext { get; set; } = string.Empty;

    /// <summary>Server-generated project orientation context. Browser input cannot populate it.</summary>
    [JsonIgnore]
    public string ServerProjectAgentMarkdownIndexContext { get; set; } = string.Empty;

    /// <summary>
    /// Resolved project references retained for message metadata and prompt construction only.
    /// </summary>
    [JsonIgnore]
    public List<ResolvedChatProjectReference> ResolvedProjectReferences { get; set; } = [];

    [JsonIgnore]
    public List<ResolvedChatMarkdownDocumentReference> ResolvedMarkdownDocumentReferences { get; set; } = [];
}

public sealed record ChatPromptSuggestionRequest([property: JsonPropertyName("assistant_message_id")] long AssistantMessageId);

public sealed record ChatPromptSuggestionResponse(
    [property: JsonPropertyName("suggestion")] string? Suggestion,
    [property: JsonPropertyName("source")] string Source);

public sealed class ChatProjectReferenceRequest
{
    [JsonPropertyName("project_id")]
    public long ProjectId { get; set; }
}

public sealed class ResolvedChatProjectReference
{
    public long ProjectId { get; init; }
    public string DisplayName { get; init; } = string.Empty;
    public string? Description { get; init; }
}

public sealed class ChatMarkdownDocumentReferenceRequest
{
    [JsonPropertyName("repository_name")]
    public string RepositoryName { get; set; } = string.Empty;

    [JsonPropertyName("path")]
    public string Path { get; set; } = string.Empty;
}

public sealed class ResolvedChatMarkdownDocumentReference
{
    public string RepositoryName { get; init; } = string.Empty;
    public string Path { get; init; } = string.Empty;
    public string Content { get; init; } = string.Empty;
    public bool IsTruncated { get; init; }
}

public sealed class CodexRuntimeHeartbeatRequest
{
    [JsonPropertyName("client_runtime_id")]
    public string ClientRuntimeId { get; set; } = string.Empty;

    [JsonPropertyName("code_project_id")]
    public long? CodeProjectId { get; set; }

    [JsonPropertyName("codex_model_id")]
    public string? CodexModelId { get; set; }

    [JsonPropertyName("codex_reasoning_effort")]
    public string? CodexReasoningEffort { get; set; }

    [JsonPropertyName("codex_sandbox_mode")]
    public string? CodexSandboxMode { get; set; }
}

public sealed class ChatImageAttachmentDto
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("file_name")]
    public string FileName { get; set; } = string.Empty;

    [JsonPropertyName("content_type")]
    public string ContentType { get; set; } = string.Empty;

    [JsonPropertyName("size_bytes")]
    public long SizeBytes { get; set; }
}

public sealed class ChatFileAttachmentDto
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("file_name")]
    public string FileName { get; set; } = string.Empty;

    [JsonPropertyName("content_type")]
    public string ContentType { get; set; } = string.Empty;

    [JsonPropertyName("size_bytes")]
    public long SizeBytes { get; set; }

    [JsonPropertyName("kind")]
    public string Kind { get; set; } = "document";

    [JsonPropertyName("extraction_status")]
    public string ExtractionStatus { get; set; } = "ready";

    [JsonPropertyName("extraction_id")]
    public string? ExtractionId { get; set; }
}

public sealed class ChatFileExtractionPreviewDto
{
    [JsonPropertyName("attachment_id")]
    public string AttachmentId { get; set; } = string.Empty;

    [JsonPropertyName("file_name")]
    public string FileName { get; set; } = string.Empty;

    [JsonPropertyName("content")]
    public string Content { get; set; } = string.Empty;

    [JsonPropertyName("truncated")]
    public bool Truncated { get; set; }
}

public sealed class ChatUploadFileDto
{
    [JsonPropertyName("id")] public string Id { get; set; } = string.Empty;
    [JsonPropertyName("file_name")] public string FileName { get; set; } = string.Empty;
    [JsonPropertyName("content_type")] public string ContentType { get; set; } = "application/octet-stream";
    [JsonPropertyName("size_bytes")] public long SizeBytes { get; set; }
    [JsonPropertyName("kind")] public string Kind { get; set; } = "document";
    [JsonPropertyName("extraction_status")] public string? ExtractionStatus { get; set; }
    [JsonPropertyName("created_at")] public DateTime CreatedAt { get; set; }
    [JsonPropertyName("session_id")] public string? SessionId { get; set; }
    [JsonPropertyName("source_attachment_id")] public string? SourceAttachmentId { get; set; }
    [JsonPropertyName("uploader_id")] public string? UploaderId { get; set; }
    [JsonPropertyName("uploader_name")] public string? UploaderName { get; set; }
}

/// <summary>OCR text derived from one server-owned image attachment.</summary>
public sealed class ChatImageOcrResult
{
    public string AttachmentId { get; set; } = string.Empty;
    public string Engine { get; set; } = "paddleocr";
    public string Language { get; set; } = "ch";
    public string Text { get; set; } = string.Empty;
    public double? Confidence { get; set; }
    public long ElapsedMs { get; set; }
    public bool FromCache { get; set; }
    public bool Truncated { get; set; }
}

public sealed class ChatTokenUsage
{
    [JsonPropertyName("prompt_tokens")]
    public int PromptTokens { get; set; }

    [JsonPropertyName("completion_tokens")]
    public int CompletionTokens { get; set; }

    [JsonPropertyName("total_tokens")]
    public int TotalTokens { get; set; }

    [JsonPropertyName("is_estimated")]
    public bool IsEstimated { get; set; }
}

public sealed class ChatDebugTraceEvent
{
    [JsonPropertyName("trace_id")]
    public string TraceId { get; set; } = string.Empty;

    [JsonPropertyName("stage")]
    public string Stage { get; set; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; set; } = string.Empty;

    [JsonPropertyName("elapsed_ms")]
    public long ElapsedMs { get; set; }

    [JsonPropertyName("duration_ms")]
    public long? DurationMs { get; set; }

    [JsonPropertyName("provider")]
    public string Provider { get; set; } = "unknown";

    [JsonPropertyName("transport")]
    public string Transport { get; set; } = "unknown";

    [JsonPropertyName("error_code")]
    public string? ErrorCode { get; set; }

    [JsonPropertyName("diagnostic_id")]
    public string? DiagnosticId { get; set; }

    [JsonPropertyName("message")]
    public string? Message { get; set; }

    [JsonPropertyName("details")]
    public Dictionary<string, string>? Details { get; set; }
}

public sealed class ChatDebugTraceRecordDto
{
    [JsonPropertyName("trace_id")]
    public string TraceId { get; set; } = string.Empty;

    [JsonPropertyName("provider")]
    public string Provider { get; set; } = "unknown";

    [JsonPropertyName("transport")]
    public string Transport { get; set; } = "unknown";

    [JsonPropertyName("created_at")]
    public DateTime CreatedAt { get; set; }

    [JsonPropertyName("expires_at")]
    public DateTime ExpiresAt { get; set; }

    [JsonPropertyName("events")]
    public List<ChatDebugTraceEvent> Events { get; set; } = [];
}

/// <summary>
/// 聊天响应，包含 LLM 生成结果和知识库引用。
/// </summary>
public sealed class ChatCompleteResponse
{
    [JsonPropertyName("debug_trace")]
    public List<ChatDebugTraceEvent>? DebugTrace { get; set; }

    /// <summary>
    /// 用户原始问题。
    /// </summary>
    [JsonPropertyName("query")]
    public string Query { get; set; } = string.Empty;

    /// <summary>
    /// LLM 面向用户生成的最终回答。
    /// </summary>
    [JsonPropertyName("answer")]
    public string Answer { get; set; } = string.Empty;

    /// <summary>
    /// 兼容字段，通常与 Answer 一致。
    /// </summary>
    [JsonPropertyName("content")]
    public string Content { get; set; } = string.Empty;

    /// <summary>
    /// 使用的模型配置 Id。
    /// </summary>
    [JsonPropertyName("model_id")]
    public string? ModelId { get; set; }

    /// <summary>
    /// 使用的模型名称。
    /// </summary>
    [JsonPropertyName("model")]
    public string? Model { get; set; }

    /// <summary>
    /// 使用的知识库名称。
    /// </summary>
    [JsonPropertyName("knowledge_base_name")]
    public string? KnowledgeBaseName { get; set; }

    /// <summary>
    /// 参与生成的引用片段。
    /// </summary>
    [JsonPropertyName("citations")]
    public List<KnowledgeCitationDto> Citations { get; set; } = [];

    [JsonPropertyName("usage")]
    public ChatTokenUsage? Usage { get; set; }
}
