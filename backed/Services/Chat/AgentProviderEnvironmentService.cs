using AiAgent.Backend.Dtos.Chat;

namespace AiAgent.Backend.Services.Chat;

public interface IAgentProviderEnvironmentService
{
    Task<List<AgentProviderEnvironmentDto>> GetEnvironmentsAsync(CancellationToken cancellationToken);
    Task<AgentProviderEnvironmentDto> GetCodexEnvironmentAsync(CancellationToken cancellationToken);
    Task<AgentProviderEnvironmentDto> GetDeepSeekEnvironmentAsync(CancellationToken cancellationToken);
}

/// <summary>Probes only configured or well-known local CLI launchers; no user text is executed.</summary>
public sealed class AgentProviderEnvironmentService : IAgentProviderEnvironmentService
{
    private readonly IConfiguration _configuration;

    private readonly AgentProviderRegistry _providers;

    public AgentProviderEnvironmentService(IConfiguration configuration, AgentProviderRegistry providers)
    {
        _configuration = configuration;
        _providers = providers;
    }

    public async Task<List<AgentProviderEnvironmentDto>> GetEnvironmentsAsync(CancellationToken cancellationToken)
    {
        var codex = await GetCodexEnvironmentAsync(cancellationToken);
        var dsh = await GetDeepSeekEnvironmentAsync(cancellationToken);
        var codeBuddy = await AgentCliProbe.ProbeAsync(CodeBuddyCandidates(), cancellationToken);
        return
        [
            codex,
            dsh,
            new AgentProviderEnvironmentDto
            {
                Id = "codebuddy", Name = "CodeBuddy Code", Command = codeBuddy.Command, Installed = codeBuddy.Installed, Version = codeBuddy.Version,
                Protocol = "交互式 CLI（待适配）", ChatSupported = false,
                Message = codeBuddy.Installed ? "已检测到 CodeBuddy CLI，但官方公开文档未提供与 Codex app-server 相同的 JSONL 协议，暂不能用于聊天接管。" : "未检测到 CodeBuddy CLI；安装命令：npm install -g @tencent-ai/codebuddy-code"
            }
        ];
    }

    public Task<AgentProviderEnvironmentDto> GetCodexEnvironmentAsync(CancellationToken cancellationToken) =>
        _providers.GetCodexSnapshotAsync(cancellationToken);

    public async Task<AgentProviderEnvironmentDto> GetDeepSeekEnvironmentAsync(CancellationToken cancellationToken)
    {
        var configured = _configuration["Dsh:Command"] ?? Environment.GetEnvironmentVariable("AIAGENT_DSH_COMMAND");
        var launcher = DshCommandLocator.Resolve(configured);
        var dsh = await AgentCliProbe.ProbeAsync([launcher], cancellationToken);
        // The official SDK bin takes a config path, and some published versions
        // do not implement --version. Treat that probe strictly as version discovery.
        var installed = dsh.Installed || DshCommandLocator.CanLocate(launcher);
        var ready = installed && DshChatService.IsConfigured(_configuration);
        return new()
        {
            Id = DshChatService.AgentId, Name = "DeepSeek Harness", Command = Path.GetFileName(launcher),
            Installed = installed, Version = dsh.Version, Protocol = "SDK JSON-RPC stdio", ChatSupported = ready,
            Message = !installed ? "服务端未检测到 DeepSeek Harness JSON-RPC 启动器。"
                : !ready ? "DeepSeek Harness 已安装，服务端运行配置尚未就绪。" : "已检测到 DeepSeek Harness 启动器。项目任务会在派单时连接运行时。"
        };
    }

    private IEnumerable<string> CodeBuddyCandidates()
    {
        yield return _configuration["CodeBuddy:Command"] ?? Environment.GetEnvironmentVariable("AIAGENT_CODEBUDDY_COMMAND") ?? string.Empty;
        yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "codebuddy.cmd");
        yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "npm", "codebuddy.cmd");
        yield return "codebuddy";
    }

}
