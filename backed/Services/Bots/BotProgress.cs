using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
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
        return new { latest, revision = Policy(room).Revision, rows = ActiveRows(id, floor, user.IsCustomer) };
    }

    public BotProgress[] Progress(AuthenticatedUser user, string id) => ActiveRows(id, Floor(Room(user, id), user.Id), user.IsCustomer);

    private BotProgress[] ActiveRows(string id, long floor, bool customer)
    {
        var active = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id && x.ParentId > floor &&
                (x.State == "running" || x.State == "stopping" || x.State == "queued"))
            .OrderByDescending(x => x.Id).Take(80)
            .Select(x => new { x.Id, x.State, x.Body, x.Progress }).ToList();
        return active.Select(x =>
        {
            var (trace, run) = ReadProgress(x.Progress, x.State, customer);
            return new BotProgress(x.Id, x.State, x.Body, trace, run);
        }).ToArray();
    }

    // Old rows contain a bare array. Only the new writer's public projection is shared with customers.
    private sealed record RunLog(DateTime StartedAt, BotRun Run, string[] Steps);
    private static (string[] Steps, BotRun? Run) ReadProgress(string? json, string state, bool customer)
    {
        if (string.IsNullOrWhiteSpace(json)) return ([], null);
        if (json.TrimStart().StartsWith('['))
            return (customer ? [] : JsonSerializer.Deserialize<string[]>(json) ?? [], null);
        var log = JsonSerializer.Deserialize<RunLog>(json)!;
        var run = log.Run;
        if (state is "running" or "stopping")
            run = run with { ElapsedMs = Math.Max(run.ElapsedMs, (long)(DateTime.UtcNow - log.StartedAt).TotalMilliseconds) };
        return (log.Steps, run);
    }

    // Persist a bounded projection, not provider payloads, raw commands, reasoning or tool output.
    private sealed class ProgressWriter(ISqlSugarClient db, long id)
    {
        private readonly List<string> steps = [];
        private readonly StringBuilder answer = new();
        public Action? Updated { get; set; }
        private long nextFlush;
        public string Text => answer.ToString();
        private readonly DateTime startedAt = DateTime.UtcNow;
        private readonly Stopwatch elapsed = Stopwatch.StartNew();
        private BotRun run = new(0, null, null, false, 0);
        public string Snapshot => JsonSerializer.Serialize(new RunLog(startedAt,
            run with { ElapsedMs = elapsed.ElapsedMilliseconds }, steps.ToArray()));

        public void SetModel(string? model, bool codex = false, string? effort = null)
        {
            if (string.IsNullOrWhiteSpace(model) || run.Model == model) return;
            // Model identifiers may be namespaced. Reject file paths, URLs and credentials.
            if (!Regex.IsMatch(model, @"\A[\p{L}\p{N}][\p{L}\p{N}._+ :()-]{0,95}(?:/[\p{L}\p{N}._+:-]{1,64})?\z")
                || model.Contains(":/") || model.StartsWith("sk-", StringComparison.OrdinalIgnoreCase)) return;
            run = run with { Model = model, Codex = codex, Effort = effort };
        }

        private void Tool(string label)
        {
            run = run with { ToolCalls = run.ToolCalls + 1 };
            Step($"第 {run.ToolCalls} 次调用 · {label}");
        }

        private static string CommandAction(string command)
        {
            bool Has(string names) => Regex.IsMatch(command, @"(?<![\w.-])(?:" + names + @")(?![\w.-])",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            if (Has(@"rg|grep|git\s+grep|select-string|findstr")) return "正在搜索项目代码";
            if (Has(@"get-content|cat|head|tail|sed|more|type")) return "正在读取文件";
            if (Has(@"get-childitem|ls|dir|find|tree")) return "正在查看目录结构";
            if (Has(@"git\s+(?:log|show|diff|status|blame)")) return "正在核对代码变更";
            if (Has(@"dotnet\s+test|pytest|vitest|jest|npm\s+test")) return "正在运行测试";
            return "正在运行项目检查";
        }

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
            else if (item.Type is "thinking" or "reasoning") Step("正在推理分析");
            else if (item.Type == "tool_result") Step("工具执行完成");
            else if (item.Type == "tool")
            {
                var text = item.Content ?? "";
                if (text.StartsWith("Codex 命令输出：")) Step("收到命令输出");
                else if (text.StartsWith("Codex CLI 正在执行：") || text.StartsWith("Codex 正在执行："))
                    Tool(CommandAction(text[(text.IndexOf('：') + 1)..]));
                else if (text.Contains("命令执行完成")) Step("项目检查完成");
                else if (text.Contains("命令执行状态")) Step("正在核对执行结果");
                else if (text.Contains("等待 CLI 新事件")) return Task.CompletedTask;
                else if (text.Contains("reasoning", StringComparison.OrdinalIgnoreCase) || text.Contains("开始分析")) Step("正在推理分析");
                else if (text.Contains("websearch", StringComparison.OrdinalIgnoreCase)) Tool("正在搜索资料");
                else if (text.Contains("toolcall", StringComparison.OrdinalIgnoreCase)) Tool("正在调用工具");
                else if (text.Contains("agentMessage", StringComparison.OrdinalIgnoreCase) || text.Contains("整理回复")) Step("正在组织回答");
                else if (text.Contains("OCR", StringComparison.OrdinalIgnoreCase)) Step("正在识别图片文字");
                else Step("正在处理项目上下文");
            }
            return Task.CompletedTask;
        }
    }
}
