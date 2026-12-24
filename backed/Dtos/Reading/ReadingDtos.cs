using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.Reading;

public sealed class ImportBookForm
{
    public string? Title { get; set; }
    public string? Category { get; set; }
    public string? Description { get; set; }
    public IFormFile? File { get; set; }
}

public sealed record ReadingBook(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("category")] string Category,
    [property: JsonPropertyName("description")] string Description,
    [property: JsonPropertyName("importer")] string Importer,
    [property: JsonPropertyName("pages")] int Pages,
    [property: JsonPropertyName("created_at")] DateTimeOffset CreatedAt,
    [property: JsonPropertyName("progress")] ReadingProgress? Progress = null);

public sealed record ReadingProgress(
    [property: JsonPropertyName("page")] int Page,
    [property: JsonPropertyName("revision")] long Revision,
    [property: JsonPropertyName("updated_at")] DateTimeOffset UpdatedAt);

public sealed record SaveReadingPosition(
    [property: JsonPropertyName("page")] int Page,
    [property: JsonPropertyName("revision")] long Revision);
