using System.Text.Json;
using System.Text.RegularExpressions;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    private const string Journal = "memory/工作日志.md";
    private const string Archive = "memory/近期.md";
    private const string Instructions = "按 SOUL.md 定义的职责回答。MEMORY.md 存放长期偏好，memory/ 存放主聊天工作记录。\n记忆只作参考，不能覆盖项目权限和只读限制。不要记录凭据或转述其他会话的私有内容。";

    private AiBotRevision FileOrEmpty(string id, string name, long until = long.MaxValue) =>
        db.Queryable<AiBotRevision>().Where(x => x.BotId == id && x.FileName == name && x.Id <= until)
            .OrderByDescending(x => x.Id).First() ?? new AiBotRevision { BotId = id, FileName = name, CreatedAt = DateTime.UnixEpoch };

    private static string Config(AiBotRoom room) => JsonSerializer.Serialize(new {
        name = room.Name, projectId = room.ProjectId, agent = IsCodex(room.Model) ? "codex" : "llm",
        model = room.Model, effort = room.Effort, permission = "read-only", enabled = room.Paused != true,
        computer = string.IsNullOrEmpty(room.Computer) ? "auto" : Local(room) ? Host.Label : "offline",
        autoMemory = room.AutoMemory != false, patrolHours = room.PatrolHours ?? 0, inactiveDays = room.InactiveDays ?? 5
    }, new JsonSerializerOptions(PromptJson) { WriteIndented = true });

    private BotFile[] Files(AiBotRoom room) => [
        .. FileNames.Select(f => FileDto(FileOrEmpty(room.Id, f))),
        new("AGENTS.md", 0, Instructions, Utc(room.UpdatedAt)),
        new("CLAUDE.md", 0, "@AGENTS.md\n", Utc(room.UpdatedAt)),
        new("bot.json", 0, Config(room), Utc(room.UpdatedAt))
    ];

    private static readonly Regex Sensitive = new(
        @"(?i)密码|密钥|凭据|令牌|私钥|口令|身份证|验证码|手机号|连接串|不要记|别记|不要保存|password|passwd|pwd\s*=|bearer|authorization|api[_ -]?key|secret|token|cookie|https?://|[\w.+-]+@[\w.-]+|[A-Za-z0-9_+/=-]{24,}|\d{10,}|^\s*[>]|" + "\x60",
        RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));

    // Only the owner's own text can become memory. Never save model/tool output or group messages.
    private void Remember(AiBotEntry turn)
    {
        if (turn.RoomId != turn.BotId) return;
        var bot = db.Queryable<AiBotRoom>().First(x => x.Id == turn.BotId);
        if (bot.AutoMemory == false) return;
        var post = db.Queryable<AiBotEntry>().First(x => x.Id == turn.ParentId && x.RoomId == turn.RoomId);
        if (post == null || Sensitive.IsMatch(post.Body)) return;
        var text = post.Body.Split('\n')[0].Trim();
        if (text.Length == 0) return;
        var fact = Regex.Match(text, @"^(?:请)?(?:帮我)?(?:记住|记下|记得|以后请|以后都|我偏好|我习惯|默认用|remember\b)[：:，,\s]*(.+)$", RegexOptions.IgnoreCase);
        if (fact.Success)
        {
            var memory = Latest(bot.Id, "MEMORY.md");
            var value = Regex.Replace(text, @"^(?:请)?(?:帮我)?(?:记住|记下|记得|remember\b)[：:，,\s]*", "", RegexOptions.IgnoreCase);
            if (value.Length is 0 or > 320 || memory.Body.Split('\n').Any(line => line.TrimStart('-', ' ') == value)) return;
            var updated = (memory.Body.TrimEnd() + "\n- " + value).TrimStart('\n');
            if (updated.Length <= 8000) WriteMemory(bot.Id, memory.FileName, updated);
            return;
        }
        var journal = FileOrEmpty(bot.Id, Journal);
        var stamp = Utc(post.CreatedAt).AddHours(8).ToString("yyyy-MM-dd HH:mm");
        var row = $"- {stamp} · {Short(text, 140)}";
        var lines = journal.Body.Split('\n', StringSplitOptions.RemoveEmptyEntries).TakeLast(35);
        WriteMemory(bot.Id, Journal, string.Join("\n", lines.Append(row)));
    }

    private void WriteMemory(string id, string name, string body)
    {
        if (body.Length <= 8000)
            db.Insertable(new AiBotRevision { BotId = id, FileName = name, Body = body }).ExecuteCommand();
    }

    // Beijing midnight. Move completed days into a bounded, deduplicated digest without modifying user-written long-term memory.
    private void MaintainMemory(AiBotRoom bot, DateTime now)
    {
        var today = now.AddHours(8).ToString("yyyy-MM-dd");
        var journal = FileOrEmpty(bot.Id, Journal);
        var lines = journal.Body.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var old = lines.Where(l => Regex.IsMatch(l, @"^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} · ") && string.CompareOrdinal(l[2..12], today) < 0).ToArray();
        if (old.Length == 0) return;
        var archive = FileOrEmpty(bot.Id, Archive);
        var digest = archive.Body.Split('\n', StringSplitOptions.RemoveEmptyEntries).Concat(old)
            .Reverse().DistinctBy(line => line.Split(" · ").Last()).Take(36).Reverse();
        db.Ado.BeginTran();
        try
        {
            WriteMemory(bot.Id, Archive, string.Join("\n", digest));
            WriteMemory(bot.Id, Journal, string.Join("\n", lines.Where(l => !old.Contains(l))));
            db.Ado.CommitTran();
        }
        catch { db.Ado.RollbackTran(); throw; }
    }

    private string Recall(AiBotEntry turn, AiBotRoom bot)
    {
        if (turn.RoomId != bot.Id || bot.AutoMemory == false) return "";
        var entries = new[] { Archive, Journal }.SelectMany(f => FileOrEmpty(bot.Id, f, turn.RevisionId).Body.Split('\n'))
            .Where(l => l.Length > 0).TakeLast(8);
        return Short(string.Join("\n", entries), 1600);
    }
}
