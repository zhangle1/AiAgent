using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.Chat;

public sealed record ChatSessionShareAnswer(
    [property: JsonPropertyName("id")] long Id,
    [property: JsonPropertyName("content")] string Content);

public sealed record ChatSessionShareLink(
    [property: JsonPropertyName("token")] string? Token,
    [property: JsonPropertyName("created_at")] DateTime CreatedAt,
    [property: JsonPropertyName("answer_count")] int AnswerCount);

public sealed record ChatSessionShareState(
    [property: JsonPropertyName("link")] ChatSessionShareLink? Link,
    [property: JsonPropertyName("answers")] IReadOnlyList<ChatSessionShareAnswer> Answers,
    [property: JsonPropertyName("preview_revision")] string? PreviewRevision);

public sealed record PublishChatSessionShareRequest(
    [property: JsonPropertyName("answer_ids")] long[]? AnswerIds,
    [property: JsonPropertyName("preview_revision")] string? PreviewRevision);

public sealed record PublicChatSessionShare(
    [property: JsonPropertyName("created_at")] DateTime CreatedAt,
    [property: JsonPropertyName("answers")] string[] Answers);
