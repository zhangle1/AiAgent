using System.Text;
using System.Text.Json;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat.Agentic;
using SqlSugar;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    public object Live(AuthenticatedUser user, string id)
    {
        var room = Room(user, id);
        var floor = Floor(room, user.Id);
        var latest = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id && x.Id > floor && (x.ParentId == 0 || x.ParentId > floor))
            .OrderByDescending(x => x.Id).Select(x => x.Id).First();
        return new { latest, revision = Policy(room).Revision, rows = ActiveRows(id, floor) };
    }

    public BotProgress[] Progress(AuthenticatedUser user, string id) => ActiveRows(id, Floor(Room(user, id), user.Id));

    private BotProgress[] ActiveRows(string id, long floor)
    {
        var active = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id && x.ParentId > floor &&
                (x.State == "running" || x.State == "stopping" || x.State == "queued"))
            .OrderByDescending(x => x.Id).Take(80)
            .Select(x => new { x.Id, x.State, x.Body, x.Progress }).ToList();
        return active.Select(x => new BotProgress(x.Id, x.State, x.Body,
            x.Progress == null ? [] : JsonSerializer.Deserialize<string[]>(x.Progress) ?? [])).ToArray();
    }

    // Persist a bounded projection, not provider payloads, raw commands, reasoning or tool output.
    private sealed class ProgressWriter(ISqlSugarClient db, long id)
    {
        private readonly List<string> steps = [];
        private readonly StringBuilder answer = new();
        public Action? Updated { get; set; }
        private long nextFlush;
        public string Text => answer.ToString();
        public string Snapshot => JsonSerializer.Serialize(steps);

        public void Step(string text)
        {
            if (steps.LastOrDefault()?.EndsWith(" · " + text, StringComparison.Ordinal) == true) return;
            if (steps.Count == 24) steps.RemoveAt(0);
            steps.Add($"{DateTime.UtcNow.AddHours(8):HH:mm:ss} · {text}");
            Flush();
        }

        public void Append(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            var first = answer.Length == 0;
            answer.Append(text);
            if (first) Step("正在生成回答");
            else if (Environment.TickCount64 >= nextFlush) Flush();
        }

        private void Flush()
        {
            var trace = Snapshot;
            var body = Short(Text, 100000);
            db.Updateable<AiBotEntry>().SetColumns(x => new AiBotEntry { Progress = trace, Body = body })
                .Where(x => x.Id == id && x.State == "running").ExecuteCommand();
            nextFlush = Environment.TickCount64 + 250;
            Updated?.Invoke();
        }

        public Task Event(AgentStreamEvent item, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (item.Type == "content") Append(item.Content);
            else if (item.Type is "tool" or "tool_result")
            {
                var text = item.Content ?? "";
                Step(text.Contains("命令输出") ? "收到命令输出" :
                    text.Contains("命令执行完成") || item.Type == "tool_result" ? "工具执行完成" :
                    text.Contains("执行：") || text.Contains("命令") ? "正在运行项目检查" :
                    text.Contains("agentMessage") ? "正在组织回答" : "Codex 正在处理项目上下文");
            }
            return Task.CompletedTask;
        }
    }
}
