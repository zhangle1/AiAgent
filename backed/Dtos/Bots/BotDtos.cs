using AiAgent.Backend.Dtos.Chat;
namespace AiAgent.Backend.Dtos.Bots;

public sealed record BotCreate(string ClientId, long ProjectId, string Name, string Template, string? Model, string? Role, string[]? Members, string? Effort = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] string? ReplyTo = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] string[]? People = null);
public sealed record BotGroupUpdate(int Revision, string[] Members, string ReplyTo, string[]? People = null);
public sealed record BotModelSelection(string Model, string? Effort);
public sealed record BotModelCatalog(BotModel[] Models, string? CodexUnavailable);
public sealed record BotSend(string ClientId, string Body, int Revision = 1, string[]? Recipients = null,
    string[]? ImageIds = null, string[]? FileIds = null, string? Target = null);
public sealed record BotAttachments(ChatImageAttachmentDto[] Images, ChatFileAttachmentDto[] Files);
public sealed record BotPerson(string Id, string Name);
public sealed record BotHeartbeat(int IdleSeconds = 0, string? Activity = null);
public sealed record BotContact(string Id, string Name, bool Online, long[] Projects, string[] ActiveProjects, int Sessions,
    bool Idle = false, bool Customer = false, string? Activity = null, bool Admin = false, bool OtherWork = false);
public sealed record BotRead(long Version);
public sealed record BotDirect(long ProjectId, string UserId);
public sealed record BotDirectory(BotContact[] Contacts, BotSummary[] Rooms, BotProject[] Projects);
public sealed record BotProject(long Id, string Name);
public sealed record BotSave(string FileName, long Version, string Body);
public sealed record BotSettings(string? Name = null, bool? Enabled = null, string? Computer = null, bool? AutoMemory = null,
    int? PatrolHours = null, int? InactiveDays = null);
public sealed record BotComputer(string Id, string Label);
public sealed record BotDismiss(string Key);
public sealed record BotTemplate(string Id, string Name, string Category, string Summary, string Role, string Example, string FirstStep, string[] Checklist, string? Requires);
public sealed record BotModel(string Id, string Name, string Provider = "llm", string[]? Efforts = null, string? DefaultEffort = null);
public sealed record BotSummary(string Id, long ProjectId, string Name, string Template, string Model, string[] Members, string Preview, DateTime UpdatedAt, string? Effort, int Revision, string ReplyTo, bool Enabled, string Computer, bool AutoMemory, int PatrolHours, int InactiveDays, string[] People, bool IsOwner, bool Direct, long Version = 0, bool Unread = false);
public sealed record BotLibrary(BotTemplate[] Templates, BotModel[] Models, BotSummary[] Rooms);
public sealed record BotFile(string FileName, long Version, string Body, DateTime CreatedAt);
public sealed record BotRun(long ElapsedMs, string? Model, string? Effort, bool Codex, int ToolCalls);
public sealed record BotMessage(long Id, string? BotId, long ParentId, long RetryOf, string State, string Body, DateTime CreatedAt, string? Model, string? Effort, string? BotName, string? BotTemplate, bool CanRetry, string[] Trace, string? SenderName, bool Mine, BotAttachments? Attachments, BotRun? Run);
public sealed record BotSuggestion(string Key, string Title, string Reason, string Source, string Draft);
public sealed record BotProgress(long Id, string State, string Body, string[] Trace, BotRun? Run);
public sealed record BotDetail(BotSummary Room, string Project, BotSummary[] Members, BotMessage[] Messages, BotFile[] Files, DateTime? CheckedAt, BotSuggestion? Suggestion, bool HasOlder, BotComputer Host, BotPerson[] People);
