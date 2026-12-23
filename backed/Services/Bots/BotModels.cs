using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat.Llm;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    // Ordinary model IDs are DB identifiers. The prefix keeps the two catalogs disjoint.
    private const string CodexPrefix = "codex:";
    private static bool IsCodex(string? id) => id?.StartsWith(CodexPrefix, StringComparison.Ordinal) == true;

    public async Task<BotModelCatalog> ModelCatalogAsync(CancellationToken ct)
    {
        var choices = new List<BotModel>();
        string? unavailable = null;
        try
        {
            var environment = await environments.GetCodexEnvironmentAsync(ct);
            if (!environment.ChatSupported) unavailable = "后端未检测到可运行的 Codex CLI，请检查安装和启动命令。";
            else
            {
                var rules = policy.GetPolicy();
                foreach (var item in rules.Models.OrderByDescending(m => m.Id == rules.DefaultModelId))
                {
                    if (!rules.AllowedModelIds.Contains(item.Id) || (!rules.AllowChatModelOverride && item.Id != rules.DefaultModelId)) continue;
                    string[] efforts = item.SupportsReasoningEffort
                        ? item.ReasoningEfforts.Intersect(rules.AllowedReasoningEfforts).ToArray() : [];
                    if (item.SupportsReasoningEffort && efforts.Length == 0) continue;
                    var preferred = efforts.Contains(rules.DefaultReasoningEffort) ? rules.DefaultReasoningEffort : efforts.FirstOrDefault();
                    if (!rules.AllowChatReasoningEffortOverride && preferred != null) efforts = [preferred];
                    choices.Add(new(CodexPrefix + item.Id, item.Name, "codex", efforts, preferred));
                }
                if (choices.Count == 0) unavailable = "请在管理配置中启用 Codex 模型及其支持的推理强度。";
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning("Bot Codex availability check failed ({Kind})", ex.GetType().Name);
            unavailable = "暂时无法读取 Codex 环境和模型策略，请重试。";
        }
        return new([.. choices, .. Models()], unavailable);
    }

    private BotModelSelection ResolveSelection(string? model, string? effort) => ResolveSelection(model, effort, out _);

    private BotModelSelection ResolveSelection(string? model, string? effort, out string runtimeName)
    {
        if (IsCodex(model))
        {
            var id = model![CodexPrefix.Length..];
            Require(!string.IsNullOrWhiteSpace(id), "请选择 Codex 模型。");
            try
            {
                var value = policy.ResolveModel(id, effort);
                runtimeName = string.IsNullOrWhiteSpace(value.AppServerModelId) ? value.Name : value.AppServerModelId;
                return new(CodexPrefix + value.Id, value.ReasoningEffort);
            }
            catch (InvalidOperationException)
            {
                throw new BotError("当前策略不允许该 Codex 模型或推理强度，请重新选择。");
            }
        }
        Require(string.IsNullOrEmpty(effort), "普通模型不支持设置 Codex 推理强度。");
        var selected = ConfiguredModels().FirstOrDefault(m => m.Id == model) ?? throw new BotError("请选择已配置的聊天模型。");
        runtimeName = selected.Model;
        return new(selected.Id, null);
    }

    public BotSummary SetModel(AuthenticatedUser user, string id, BotModelSelection selection)
    {
        lock (gate)
        {
            var room = Room(user, id, true);
            var target = ResolveSelection(selection.Model, selection.Effort);
            room.Model = target.Model;
            room.Effort = target.Effort;
            db.Updateable(room).UpdateColumns(x => new { x.Model, x.Effort }).ExecuteCommand();
            return Summary(room);
        }
    }

    private async Task<string> ReplyAsync(AiBotEntry turn, AiBotRoom bot, LlmMessage[] prompt, ProgressWriter progress, CancellationToken ct, bool customerChat)
    {
        var target = ResolveSelection(turn.Model ?? bot.Model, turn.Model == null ? bot.Effort : turn.Effort, out var runtimeName);
        if (!IsCodex(target.Model))
        {
            var context = await PrepareMedia(turn, null, progress, ct);
            if (context.Length > 0) prompt = [.. prompt, new LlmMessage { Role = "user", Content = context }];
            progress.SetModel(runtimeName);
            progress.Step("正在请求聊天模型");
            var finished = false;
            await foreach (var chunk in llm.StreamAsync(prompt, target.Model, ct))
            {
                if (!string.IsNullOrWhiteSpace(chunk.Model)) progress.SetModel(chunk.Model);
                if (!string.IsNullOrEmpty(chunk.ReasoningContent)) progress.Step("正在推理分析");
                progress.Append(chunk.Content);
                if (chunk.ProviderStreamCompleted || !string.IsNullOrEmpty(chunk.FinishReason)) finished = true;
            }
            Require(finished, "模型连接中断，未收到完整回复。");
            return progress.Text;
        }
        progress.Step("正在连接 Codex，检查项目工作区");

        var environment = await environments.GetCodexEnvironmentAsync(ct);
        Require(environment.ChatSupported, "后端暂时无法运行 Codex，请检查 CLI 或切换到普通模型。");
        var (room, _) = Authorize(turn);
        var joinedAfter = Math.Max(Boundary(room, bot.Id), People(room).SharedAfter);
        var runtime = "bot-" + (room.Participants != null
            ? Key(new { bot.UserId, turn.RoomId, turn.BotId, joinedAfter, shared = true })
            : joinedAfter == 0 ? Key(new { bot.UserId, turn.RoomId, turn.BotId })
            : Key(new { bot.UserId, turn.RoomId, turn.BotId, joinedAfter }));
        var request = new ChatCompleteRequest
        {
            RuntimeUserId = bot.UserId, SessionId = runtime, ClientRuntimeId = runtime, IsBotTurn = true, Agent = "codex",
            CodeProjectId = room.ProjectId, CodexSandboxMode = "read-only",
            CodexModelId = target.Model[CodexPrefix.Length..], CodexReasoningEffort = target.Effort,
            Message = customerChat ? $"{prompt[0].Content}\n请在群所属项目内只读检查相关代码，核实问题后向客户解释原因、处理步骤和需要补充的信息。不得修改文件、提交、调用外部服务、读取凭据或其他会话。不要披露内部路径、源代码或敏感信息。\n{prompt[1].Content}"
                : $"{prompt[0].Content}\n仅在所属项目内只读核对相关文件，标注路径。不得修改文件、提交、调用外部服务或读取凭据。\n{prompt[1].Content}"
        };
        // No browser-provided workspace, command, native thread binding or personal chat memory.
        await PrepareMedia(turn, request, progress, ct);
        progress.SetModel(runtimeName, true, target.Effort);
        progress.Step("正在请求 Codex");
        var response = await codex.CompleteAsync(request, progress.Event, ct);
        return response.Answer;
    }
}
