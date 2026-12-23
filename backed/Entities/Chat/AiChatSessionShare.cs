using SqlSugar;

namespace AiAgent.Backend.Entities.Chat;

[SugarTable("ai_chat_session_share")]
[SugarIndex("ux_chat_session_share_token", nameof(TokenDigest), OrderByType.Asc, true)]
public sealed class AiChatSessionShare
{
    [SugarColumn(IsPrimaryKey = true, Length = 64)]
    public string SessionId { get; set; } = string.Empty;

    [SugarColumn(Length = 64)]
    public string TokenDigest { get; set; } = string.Empty;

    [SugarColumn(Length = 256)]
    public string ProtectedToken { get; set; } = string.Empty;

    [SugarColumn(ColumnDataType = "nvarchar(max)")]
    public string SnapshotJson { get; set; } = string.Empty;

    public int AnswerCount { get; set; }
    public DateTime CreatedAt { get; set; }
}
