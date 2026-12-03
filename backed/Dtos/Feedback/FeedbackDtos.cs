using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.Feedback;

public sealed record FeedbackSummary(
    [property: JsonPropertyName("id")] Guid Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("category")] string Category,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("created_at")] DateTimeOffset CreatedAt,
    [property: JsonPropertyName("is_mine")] bool IsMine,
    [property: JsonPropertyName("can_view_details")] bool CanViewDetails);

public sealed record FeedbackPage(
    [property: JsonPropertyName("items")] FeedbackSummary[] Items,
    [property: JsonPropertyName("has_more")] bool HasMore);

public sealed record FeedbackAttachment(
    [property: JsonPropertyName("id")] Guid Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("content_type")] string ContentType,
    [property: JsonPropertyName("size_bytes")] long SizeBytes);

public sealed record FeedbackDetail(
    [property: JsonPropertyName("summary")] FeedbackSummary Summary,
    [property: JsonPropertyName("description")] string Description,
    [property: JsonPropertyName("submitted_by")] string SubmittedBy,
    [property: JsonPropertyName("attachments")] FeedbackAttachment[] Attachments,
    [property: JsonPropertyName("resolution")] string Resolution,
    [property: JsonPropertyName("updated_at")] DateTimeOffset UpdatedAt,
    [property: JsonPropertyName("version")] int Version,
    [property: JsonPropertyName("can_manage")] bool CanManage);

public sealed class CreateFeedbackForm
{
    public string? Title { get; set; }
    public string? Category { get; set; }
    public string? Description { get; set; }
    public List<IFormFile> Files { get; set; } = [];
}

public sealed record UpdateFeedbackRequest(
    [property: JsonPropertyName("status")] string? Status,
    [property: JsonPropertyName("resolution")] string? Resolution,
    [property: JsonPropertyName("version")] int Version);
