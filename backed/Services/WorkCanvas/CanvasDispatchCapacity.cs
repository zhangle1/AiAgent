using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Services.Chat;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed class CanvasDispatchCapacity(IConfiguration configuration, AgentProviderSessionCapacity? providers = null)
{
    internal const int HostLimit = 16;
    private static readonly IReadOnlyDictionary<string, int> Empty = new Dictionary<string, int>();
    private IReadOnlyDictionary<string, int> inUse = Empty;

    internal int UserLimit => int.TryParse(configuration["WorkCanvas:MaxConcurrentTasksPerUser"], out var configured)
        ? Math.Clamp(configured, 1, HostLimit) : 10;
    internal int CodexLimit => CodexChatService.MaxSessionsPerUser(configuration);
    internal int DeepSeekLimit => DshChatService.MaxSessionsPerUser(configuration);
    internal int CodexChatSessions(string userId) => providers?.Codex.BrowserSessions(userId) ?? 0;
    internal int DeepSeekChatSessions(string userId) => providers?.DeepSeek.BrowserSessions(userId) ?? 0;

    internal void Publish(IEnumerable<string> runningUsers) => Volatile.Write(ref inUse,
        runningUsers.GroupBy(userId => userId, StringComparer.Ordinal).ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal));

    internal CanvasDispatchCapacityDto ForUser(string userId) => new(Volatile.Read(ref inUse).GetValueOrDefault(userId),
        UserLimit, CodexLimit, DeepSeekLimit, CodexChatSessions(userId), DeepSeekChatSessions(userId));
}
