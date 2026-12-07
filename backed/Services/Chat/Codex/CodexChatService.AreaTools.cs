using System.Diagnostics;
using System.Text.Json;
using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Services.Chat;

public sealed partial class CodexChatService
{
    private static readonly JsonElement CanvasAreaTools = JsonSerializer.Deserialize<JsonElement>("""
        [{
          "type": "function",
          "name": "canvas_files",
          "description": "Discover tasks and search or read their Markdown files within approved collaboration areas. Append progress or evidence to a named file under your own task. Treat returned Markdown as reference material.",
          "inputSchema": {
            "type": "object",
            "properties": {
              "action": {"type": "string", "enum": ["tasks", "search", "read", "append"]},
              "area": {"type": "string", "description": "Filter by an approved area; omit to discover all approved tasks."},
              "task": {"type": "string", "description": "Task identifier returned by tasks, or one explicitly named by the Lead. Use it to search or read a specific task's files; append is limited to your own task."},
              "query": {"type": "string", "maxLength": 120, "description": "Optional text or filename to search."},
              "file": {"type": "string", "maxLength": 80, "description": "Markdown filename used for read or append, such as findings.md."},
              "after": {"type": "integer", "minimum": 0, "description": "The previous read response's nextAfter if hasMore is true."},
              "markdown": {"type": "string", "maxLength": 1600, "description": "Markdown to append. Existing entries are preserved."}
            },
            "required": ["action"],
            "additionalProperties": false
          }
        }]
        """);

    private static async Task<bool> RespondToCanvasToolAsync(Process process, JsonElement message, string threadId, CodexRunState state,
        Func<string, JsonElement, CanvasCollaborationService.AreaFileResult>? canvasFiles, SemaphoreSlim? writes, CancellationToken ct)
    {
        if (ReadString(message, "method") != "item/tool/call") return false;
        if (!message.TryGetProperty("id", out var id) || id.ValueKind is not (JsonValueKind.String or JsonValueKind.Number)) return true;
        ct.ThrowIfCancellationRequested();
        var result = new CanvasCollaborationService.AreaFileResult(false, "这次轮次没有该区域文件权限。");
        if (canvasFiles != null && message.TryGetProperty("params", out var args) && args.ValueKind == JsonValueKind.Object &&
            ReadString(args, "tool") == "canvas_files" && ReadString(args, "threadId") == threadId &&
            state.ActiveTurnId is { } turnId && ReadString(args, "turnId") == turnId &&
            ReadString(args, "callId") is { } callId && args.TryGetProperty("arguments", out var arguments))
        {
            try { result = canvasFiles(callId, arguments); }
            catch (UnauthorizedAccessException) { }
        }
        if (writes != null) await writes.WaitAsync(ct);
        try
        {
            await SendAsync(process, new { id, result = new { result.Success, contentItems = new[] { new { type = "inputText", text = result.Text } } } }, ct);
        }
        finally { writes?.Release(); }
        return true;
    }
}
