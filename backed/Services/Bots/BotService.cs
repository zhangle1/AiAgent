using System.Security.Cryptography;
using System.Text.Json;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Llm;
using AiAgent.Backend.Services.Settings;
using SqlSugar;

namespace AiAgent.Backend.Services.Bots;

public sealed class BotError(string message, int status = 400) : Exception(message)
{
    public int Status => status;
}

public sealed partial class BotService(ISqlSugarClient db, IProjectAccessService access, IModelCatalogService catalog,
    ILlmChatClient llm, ILogger<BotService> logger, ICodexModelPolicyService policy,
    ICodexChatService codex, IAgentProviderEnvironmentService environments, IChatImageAttachmentService? images = null,
    IChatFileAttachmentService? files = null, IImageOcrPolicyService? imagePolicy = null, IImageOcrService? ocr = null,
    TeamEvents? events = null)
{
    // Single API host. Serialize short mutations only, never hold this gate while calling a provider.
    private readonly object gate = new();
    private static readonly string[] FileNames = ["SOUL.md", "MEMORY.md", Journal, Archive];
    private static string Key(object value) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));
    private static string Short(string? s, int n) => s is null ? "" : s.Length <= n ? s : s[..(char.IsHighSurrogate(s[n-1]) ? n-1 : n)] + "…";
    private static string[] MemberIds(AiBotRoom room) => room.Members.Split(',', StringSplitOptions.RemoveEmptyEntries);
    private static DateTime Utc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);
    private static BotSummary Summary(AiBotRoom r)
    {
        var policy = Policy(r);
        return new(r.Id, r.ProjectId, r.Name, r.Template, r.Model, MemberIds(r), r.Preview, Utc(r.UpdatedAt), r.Effort, policy.Revision, policy.ReplyTo,
            r.Paused != true, r.Computer ?? "", r.AutoMemory != false, r.PatrolHours ?? 0, r.InactiveDays ?? 5,
            People(r).Joined.Keys.ToArray(), true, People(r).Direct);
    }
    private static BotFile FileDto(AiBotRevision f) => new(f.FileName, f.Id, f.Body, Utc(f.CreatedAt));
    private static void Require(bool condition, string error, int status = 400)
    {
        if (!condition) throw new BotError(error, status);
    }

    private IEnumerable<AiAgent.Backend.Models.Settings.CatalogModel> ConfiguredModels()
    {
        var service = catalog.Load(true).Services.Llm;
        return service.Profiles.Where(p => !string.IsNullOrWhiteSpace(p.BaseUrl)).SelectMany(p => p.Models)
            .Where(m => !string.IsNullOrWhiteSpace(m.Id) && !string.IsNullOrWhiteSpace(m.Model))
            .DistinctBy(m => m.Id).OrderByDescending(m => m.Id == service.ActiveModelId);
    }

    private BotModel[] Models() => ConfiguredModels().Select(m => new BotModel(m.Id, m.Name)).ToArray();

    public BotLibrary Library(AuthenticatedUser user)
    {
        Require(!user.IsCustomer, "客户账号仅可使用团队聊天。", 403);
        var allowed = access.GetAccessibleProjectIds(user);
        var ids = allowed.Count == 0 ? [] : db.Queryable<AiCodeProject>()
            .Where(x => allowed.Contains(x.Id) && x.IsDeleted == false).Select(x => x.Id).ToList();
        var rooms = VisibleRooms(user, ids, false).Where(r => !People(r).Direct).Select(r => VisibleRoom(r, user.Id)).ToArray();
        return new(Templates, Models(), rooms);
    }

    private AiBotRoom Room(AuthenticatedUser user, string id, bool single = false)
    {
        var room = db.Queryable<AiBotRoom>().First(x => x.Id == id);
        if (!single && room != null && IsPersonalDirect(room) && Floor(room, user.Id) != long.MaxValue &&
            !(user.IsCustomer && room.UserId == user.Id) && !Account(room.UserId).IsCustomer)
            return room;
        if (room == null || room.ProjectId == 0 || single && room.Template == "group" ||
            (user.IsCustomer ? room.UserId == user.Id || room.Template != "group" : !access.CanAccess(user, room.ProjectId)))
            throw new BotError("找不到 Bot 或无项目访问权限。", 404);
        if (room.UserId != user.Id && (room.Template != "group" || Floor(room, user.Id) == long.MaxValue ||
            !access.CanAccess(Account(room.UserId), room.ProjectId)))
            throw new BotError("找不到 Bot 或无项目访问权限。", 404);
        return room;
    }

    private AiBotRoom[] Members(AuthenticatedUser user, long project, string[] ids)
    {
        if (ids.Length == 0) return [];
        var members = db.Queryable<AiBotRoom>().Where(x => ids.Contains(x.Id) && x.UserId == user.Id &&
            x.ProjectId == project && x.Template != "group").ToList();
        Require(members.Count == ids.Length, "请选择同一项目下的不同 Bot。");
        return members.OrderBy(x => Array.IndexOf(ids, x.Id)).ToArray();
    }

    public BotSummary Create(AuthenticatedUser user, BotCreate input)
    {
        Require(access.CanAccess(user, input.ProjectId), "项目不可用。", 403);
        Require(Guid.TryParse(input.ClientId, out var client), "创建编号无效。");
        var id = Key(new { user.Id, client });
        var fingerprint = Key(input);
        var name = input.Name?.Trim() ?? "";
        ValidateName(name);
        lock (gate)
        {
            var existing = db.Queryable<AiBotRoom>().First(x => x.Id == id);
            if (existing != null)
            {
                Require(existing.Fingerprint == fingerprint, "创建编号已使用。", 409);
                return Summary(existing);
            }
            Require(!db.Queryable<AiBotRoom>().Any(x => x.UserId == user.Id && x.ProjectId == input.ProjectId && x.Name == name), "项目中已有同名 Bot 或群组。", 409);
            var room = new AiBotRoom { Id = id, Name = name, UserId = user.Id, ProjectId = input.ProjectId, Template = input.Template, Fingerprint = fingerprint };
            var role = input.Role?.Trim() ?? "";
            if (input.Template == "group")
            {
                var replyTo = input.ReplyTo ?? "none";
                var people = ValidatePeople(user, input.ProjectId, input.People ?? []);
                if (people.Length > 0) room.Participants = JsonSerializer.Serialize(new Participants(people.ToDictionary(k => k, _ => 0L), 0));
                room.Members = string.Join(",", ValidateGroup(user, input.ProjectId, input.Members, replyTo));
                room.GroupPolicy = JsonSerializer.Serialize(new GroupPolicy(1, replyTo, []));
            }
            else
            {
                var template = Templates.FirstOrDefault(t => t.Id == input.Template) ?? throw new BotError("模板不可用。");
                var model = ResolveSelection(input.Model, input.Effort);
                room.AutoMemory = true;
                room.Model = model.Model;
                room.Effort = model.Effort;
                if (role == "") role = template.Role;
                Require(role.Length <= 4000, "职责最多 4000 字。");
                room.Preview = template.FirstStep;
            }
            db.Ado.BeginTran();
            try
            {
                db.Insertable(room).ExecuteCommand();
                if (room.Template != "group")
                    foreach (var file in FileNames)
                        db.Insertable(new AiBotRevision { BotId = id, FileName = file, Body = file == "SOUL.md" ? role : "" }).ExecuteCommand();
                db.Ado.CommitTran();
            }
            catch { db.Ado.RollbackTran(); throw; }
            Changed(room);
            return Summary(room);
        }
    }

    private AiBotRevision Latest(string id, string file, long until = long.MaxValue) =>
        db.Queryable<AiBotRevision>().Where(x => x.BotId == id && x.FileName == file && x.Id <= until)
            .OrderByDescending(x => x.Id).First() ?? throw new BotError("文件不存在。", 404);

    public BotFile Save(AuthenticatedUser user, string id, BotSave input)
    {
        lock (gate)
        {
            Room(user, id, true);
            Require(FileNames.Contains(input.FileName), "文件名无效。");
            var body = input.Body ?? "";
            Require(input.FileName == "SOUL.md" ? !string.IsNullOrWhiteSpace(body) && body.Length <= 4000 : body.Length <= 8000, "职责不能为空，最多 4000 字。记忆最多 8000 字。");
            var old = FileOrEmpty(id, input.FileName);
            Require(old.Id == input.Version, "文件已在其他窗口更新，请复制当前编辑内容后重新加载。", 409);
            if (old.Body == body) return FileDto(old);
            var row = new AiBotRevision { BotId = id, FileName = input.FileName, Body = body };
            row.Id = db.Insertable(row).ExecuteReturnBigIdentity();
            return FileDto(row);
        }
    }

    public BotFile[] History(AuthenticatedUser user, string id, string file)
    {
        Room(user, id, true);
        Require(FileNames.Contains(file), "文件名无效。");
        return db.Queryable<AiBotRevision>().Where(x => x.BotId == id && x.FileName == file)
            .OrderByDescending(x => x.Id).Take(20).ToList().Select(FileDto).ToArray();
    }

    public BotDetail Detail(AuthenticatedUser user, string id, long? before = null)
    {
        var room = Room(user, id);
        var project = user.IsCustomer || People(room).Direct ? "" : db.Queryable<AiCodeProject>().Where(x => x.Id == room.ProjectId).Select(x => x.DisplayName).First();
        var group = room.Template == "group";
        var members = group ? Members(Account(room.UserId), room.ProjectId, MemberIds(room)) : [room];
        var floor = Floor(room, user.Id);
        var limit = before ?? long.MaxValue;
        var rows = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id && x.Id < limit && x.Id > floor && (x.ParentId == 0 || x.ParentId > floor)).OrderByDescending(x => x.Id).Take(81).ToList();
        var messages = Messages(room, members, rows, user.Id, user.IsCustomer);
        if (user.IsCustomer)
            return new(CustomerSummary(VisibleRoom(room, user.Id)), "", members.Select(m => CustomerSummary(Summary(m)) with
                { Preview = "", Enabled = m.Paused != true && Local(m) }).ToArray(),
                messages,
                [], null, null, rows.Count > 80, new("", ""), Roster(room));
        var patrol = group ? null : db.Queryable<AiBotPatrol>().First(x => x.BotId == id);
        return new(VisibleRoom(room, user.Id), project, members.Select(m => room.UserId == user.Id ? Summary(m) :
            Summary(m) with { Preview = "", IsOwner = false, Computer = Local(m) ? "" : "offline" }).ToArray(), messages,
            group ? [] : Files(room),
            patrol == null ? null : Utc(patrol.CheckedAt), patrol is { Dismissed: false } ? CurrentSuggestion(room, patrol.EvidenceKey) : null, rows.Count > 80, Host, Roster(room));
    }
}
