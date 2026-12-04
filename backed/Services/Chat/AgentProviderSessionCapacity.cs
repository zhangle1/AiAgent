using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Services.Chat;

public sealed class AgentProviderSessionCapacity(CanvasCollaborationWakeup wakeup)
{
    internal ProviderSessionSlots Codex { get; } = new("Codex", wakeup.Notify);
    internal ProviderSessionSlots DeepSeek { get; } = new("DeepSeek Harness", wakeup.Notify);
}

internal sealed class ProviderSessionSlots(string providerName, Action? browserSlotReleased = null) : IDisposable
{
    private sealed class Account
    {
        public Dictionary<string, bool> Sessions { get; } = new(StringComparer.Ordinal);
        public TaskCompletionSource Changed { get; set; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private readonly object sync = new();
    private readonly Dictionary<string, Account> accounts = new(StringComparer.Ordinal);
    private bool disposed;

    internal IDisposable Acquire(string? userId, string? sessionId, int limit) =>
        TryAcquire(userId, sessionId, limit, canvas: false).Lease!;

    internal async ValueTask<IDisposable> AcquireCanvasAsync(string? userId, string? sessionId, int limit,
        Func<CancellationToken, Task> onWaiting, Action revalidate, CancellationToken token)
    {
        var reportedWaiting = false;
        while (true)
        {
            token.ThrowIfCancellationRequested();
            var (lease, available) = TryAcquire(userId, sessionId, limit, canvas: true);
            if (lease != null)
            {
                try
                {
                    if (reportedWaiting) revalidate();
                    token.ThrowIfCancellationRequested();
                    return lease;
                }
                catch { lease.Dispose(); throw; }
            }
            if (!reportedWaiting)
            {
                reportedWaiting = true;
                await onWaiting(token);
            }
            await available!.WaitAsync(token);
        }
    }

    internal bool IsActive(string userId, string sessionId)
    {
        lock (sync)
            return accounts.TryGetValue(userId, out var account) && account.Sessions.ContainsKey(sessionId);
    }

    internal int BrowserSessions(string userId)
    {
        lock (sync)
            return accounts.TryGetValue(userId, out var account) ? account.Sessions.Values.Count(canvas => !canvas) : 0;
    }

    private (IDisposable? Lease, Task? Available) TryAcquire(string? userId, string? sessionId, int limit, bool canvas)
    {
        var user = string.IsNullOrWhiteSpace(userId) ? throw new UnauthorizedAccessException() : userId.Trim();
        var session = string.IsNullOrWhiteSpace(sessionId)
            ? throw new InvalidOperationException($"A {providerName} request requires a chat session.") : sessionId.Trim();
        lock (sync)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (!accounts.TryGetValue(user, out var account)) accounts.Add(user, account = new());
            if (account.Sessions.ContainsKey(session)) throw new InvalidOperationException($"This {providerName} session is already running.");
            if (account.Sessions.Count >= limit)
            {
                if (canvas) return (null, account.Changed.Task);
                throw new InvalidOperationException($"A user can run at most {limit} {providerName} sessions at the same time.");
            }
            account.Sessions.Add(session, canvas);
            return (new Lease(this, user, session), null);
        }
    }

    private void Release(string user, string session)
    {
        bool canvas;
        lock (sync)
        {
            if (!accounts.TryGetValue(user, out var account) || !account.Sessions.Remove(session, out canvas)) return;
            account.Changed.TrySetResult();
            if (account.Sessions.Count == 0) accounts.Remove(user);
            else account.Changed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        }
        if (!canvas) browserSlotReleased?.Invoke();
    }

    public void Dispose()
    {
        lock (sync)
        {
            disposed = true;
            foreach (var account in accounts.Values) account.Changed.TrySetResult();
            accounts.Clear();
        }
    }

    private sealed class Lease(ProviderSessionSlots owner, string user, string session) : IDisposable
    {
        private int disposed;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) == 0) owner.Release(user, session);
        }
    }
}
