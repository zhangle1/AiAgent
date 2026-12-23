namespace AiAgent.Backend.Services.PerformanceMonitor;

public record Account(string Login, string PasswordHash, string Role);
public interface IStore : IDisposable
{
    void Audit(string action, string ip);
    void Add(Target t, string secret);
    bool Update(Target t, string secret);
    void Remove(string id);
    Target[] Targets();
    string Secret(string id);
    void SaveHost(HostSample host);
    HostSample[] Hosts(long now);
    Store.Minute[] Minutes(string id, long end);
    void Append(Target target, Frame frame, HostSample? host = null);
    Frame? Snapshot(string id, long end);
    Store.Window Query(Target target, long end, int minutes);
    void Clean(long before);
    int Import(LogBatch batch);
    List<SourceInfo> Sources(bool hosts);
    LogEntry[] Logs(string source, long start, long end);
    HostSample[] HostHistory(string id, long start, long end);
    void VisitFrames(string id, long start, long end, Action<Frame> visit, CancellationToken ct);
    List<Store.Hour> Hourly(string id, long start, long end, CancellationToken ct);
    Account[] Users();
    void AddUser(Account account);
    void ChangePassword(string login, string hash);
    int SamplingSeconds();
    void SaveInterval(int seconds);
    string? PlatformName();
    void SavePlatformName(string name);
}
