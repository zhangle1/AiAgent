using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.Chat;

public class ChatSessionSummaryDto
{
    [JsonPropertyName("id")] public string Id { get; set; } = string.Empty;
    [JsonPropertyName("title")] public string Title { get; set; } = string.Empty;
    [JsonPropertyName("created_at")] public DateTime CreatedAt { get; set; }
    [JsonPropertyName("updated_at")] public DateTime UpdatedAt { get; set; }
    [JsonPropertyName("message_count")] public int MessageCount { get; set; }
    [JsonPropertyName("last_message")] public string LastMessage { get; set; } = string.Empty;
    [JsonPropertyName("project_id")] public long? ProjectId { get; set; }
    [JsonPropertyName("project_name")] public string? ProjectName { get; set; }
    [JsonPropertyName("sort_order")] public int SortOrder { get; set; }
    [JsonPropertyName("priority")] public string Priority { get; set; } = "normal";
    [JsonPropertyName("is_pinned")] public bool IsPinned { get; set; }
    [JsonPropertyName("agent")] public string? Agent { get; set; }
    [JsonPropertyName("model_id")] public string? ModelId { get; set; }
    [JsonPropertyName("model")] public string? Model { get; set; }
}

public sealed class ChatQuestionDto
{
    [JsonPropertyName("id")] public long Id { get; set; }
    [JsonPropertyName("preview")] public string Preview { get; set; } = string.Empty;
}

public sealed class ChatSessionDetailDto : ChatSessionSummaryDto
{
    [JsonPropertyName("messages_after_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? MessagesAfterId { get; set; }
    /// <summary>ID immediately before the first row in a requested page. IDs need not be consecutive.</summary>
    [JsonPropertyName("previous_message_id"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? PreviousMessageId { get; set; }
    [JsonPropertyName("preferences")] public Dictionary<string, object?> Preferences { get; set; } = [];
    [JsonPropertyName("messages")] public List<ChatSessionMessageDto> Messages { get; set; } = [];
}

public sealed class ChatSessionMessageDto
{
    [JsonPropertyName("id")] public long Id { get; set; }
    [JsonPropertyName("role")] public string Role { get; set; } = string.Empty;
    [JsonPropertyName("content")] public string Content { get; set; } = string.Empty;
    [JsonPropertyName("thinking")] public string? Thinking { get; set; }
    [JsonPropertyName("citations")] public object? Citations { get; set; }
    [JsonPropertyName("metadata")] public object? Metadata { get; set; }
    [JsonPropertyName("created_at")] public DateTime CreatedAt { get; set; }
}

public sealed class RenameChatSessionRequest
{
    [JsonPropertyName("title")] public string Title { get; set; } = string.Empty;
}

public sealed class CreateChatSessionRequest
{
    [JsonPropertyName("project_id")] public long ProjectId { get; set; }
    [JsonPropertyName("title")] public string? Title { get; set; }
}

public sealed class ReorderChatSessionsRequest
{
    [JsonPropertyName("session_ids")] public List<string> SessionIds { get; set; } = [];
}

public sealed class UpdateChatSessionMetaRequest
{
    [JsonPropertyName("priority")] public string? Priority { get; set; }
    [JsonPropertyName("is_pinned")] public bool? IsPinned { get; set; }
}

public sealed class ChatProjectPreferenceDto
{
    [JsonPropertyName("project_id")] public long ProjectId { get; set; }
    [JsonPropertyName("is_pinned")] public bool IsPinned { get; set; }
    [JsonPropertyName("is_archived")] public bool IsArchived { get; set; }
    [JsonPropertyName("sort_mode")] public string SortMode { get; set; } = "updated";
}

public sealed class UpdateChatProjectPreferenceRequest
{
    [JsonPropertyName("is_pinned")] public bool? IsPinned { get; set; }
    [JsonPropertyName("is_archived")] public bool? IsArchived { get; set; }
    [JsonPropertyName("sort_mode")] public string? SortMode { get; set; }
}

public sealed class ChatSidebarPreferenceDto
{
    [JsonPropertyName("project_sort_mode")] public string ProjectSortMode { get; set; } = "recent";
}

public sealed class UpdateChatSidebarPreferenceRequest
{
    [JsonPropertyName("project_sort_mode")] public string? ProjectSortMode { get; set; }
}
