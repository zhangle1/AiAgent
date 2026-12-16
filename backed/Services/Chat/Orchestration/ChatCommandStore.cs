using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Collections.Concurrent;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.WorkCanvas;
using SqlSugar;

namespace AiAgent.Backend.Services.Chat;

/// <summary>Durable at-most-once admission. Interrupted commands are never executed again.</summary>
public sealed class ChatCommandStore(ISqlSugarClient database, Bots.TeamEvents? teamEvents = null)
{
    internal const string CanvasCollaborationCommandPrefix = "canvas-collaboration-";
    private readonly ISqlSugarClient _database = database;
    private void NotifyActivity(long? project) => teamEvents?.Activity(project);
    private static readonly string InstanceId = Guid.NewGuid().ToString("N");
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly ConcurrentDictionary<string, LiveCommand> Active = new();

    private sealed class LiveCommand(CancellationTokenSource cancellation)
    {
        public CancellationTokenSource Cancellation => cancellation;
        private readonly object gate = new();
        private TaskCompletionSource? next;
        public Task WaitForChange()
        {
            lock (gate) return (next ??= new(TaskCreationOptions.RunContinuationsAsynchronously)).Task;
        }
        public void Notify()
        {
            lock (gate) { next?.TrySetResult(); next = null; }
        }
    }

    public static string Fingerprint(ChatCompleteRequest request)
    {
        var json = JsonSerializer.SerializeToNode(request, JsonOptions)!.AsObject();
        foreach (var key in new[] { "command_id", "recover_only", "client_runtime_id", "trace_id", "debug_trace", "prompt_suggestions" }) json.Remove(key);
        return Hash(json.ToJsonString());
    }
    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    internal static string Key(string userId, string commandId) => Hash(userId + ":" + commandId);
    internal static bool IsCurrentRunning(AiChatCommand command) => command.Status == "running" && command.InstanceId == InstanceId;

    public Lease? Begin(ChatCompleteRequest request, AuthenticatedUser user, IReadOnlyCollection<long>? materialProjectIds = null)
    {
        if (request.RecoverOnly && (request.Goal != null || string.IsNullOrWhiteSpace(request.CommandId)))
            throw new InvalidOperationException("Recovery requires an ordinary chat command ID.");
        if (request.Goal != null || string.IsNullOrWhiteSpace(request.CommandId)) return null;
        if (request.CommandId.Length > 128 || string.IsNullOrWhiteSpace(request.RuntimeUserId) || string.IsNullOrWhiteSpace(request.SessionId))
            throw new InvalidOperationException("Invalid command identity.");
        using var db = _database.CopyNew();
        var session = db.Queryable<AiChatSession>().First(x => x.Id == request.SessionId && x.UserId == user.Id && !x.IsDeleted);
        if (session == null || user.Id != request.RuntimeUserId)
            throw new UnauthorizedAccessException();
        var id = Key(request.RuntimeUserId, request.CommandId);
        var row = db.Queryable<AiChatCommand>().InSingle(id);
        var projectIds = row == null
            ? request.ProjectReferences.Select(x => x.ProjectId).Concat(new[] { request.CodeProjectId, session.CodeProjectId }.OfType<long>())
                .Concat(materialProjectIds ?? []).Distinct().ToArray()
            : JsonSerializer.Deserialize<long[]>(row.ProjectIdsJson ?? "[]")!;
        var access = new ProjectAccessService(db);
        if (projectIds.Any(projectId => !access.CanAccess(user, projectId))) throw new UnauthorizedAccessException();
        if (row == null && request.RecoverOnly) throw new InvalidOperationException("Command outcome unknown; automatic replay stopped.");
        var fingerprint = Fingerprint(request);
        var trackCanvasStarts = request.CommandId.StartsWith(CanvasCollaborationCommandPrefix, StringComparison.Ordinal);
        if (row == null)
        {
            row = new AiChatCommand
            {
                Id = id, SessionId = request.SessionId, Fingerprint = fingerprint, InstanceId = InstanceId, Status = "running",
                ProjectIdsJson = JsonSerializer.Serialize(projectIds), ProviderStartCount = trackCanvasStarts ? 0 : null
            };
            try
            {
                db.Insertable(row).ExecuteCommand();
                NotifyActivity(session.CodeProjectId);
                return new Lease(this, row, true, trackCanvasStarts, session.CodeProjectId);
            }
            catch
            {
                // Only a verified winning row makes an insert failure a duplicate.
                row = db.Queryable<AiChatCommand>().InSingle(id);
                if (row == null) throw;
            }
        }
        if (row.SessionId != request.SessionId || (!request.RecoverOnly && row.Fingerprint != fingerprint))
            throw new InvalidOperationException("Command ID was reused with different input.");
        return new Lease(this, row, false);
    }

    public bool Cancel(ChatCompleteRequest request, AuthenticatedUser user)
    {
        request.RecoverOnly = true;
        using var lease = Begin(request, user);
        if (lease == null) return false;
        return lease.Cancel();
    }

    public sealed class Lease(ChatCommandStore store, AiChatCommand row, bool owner, bool trackCanvasStarts = false, long? project = null) : IDisposable
    {
        public bool IsOwner => owner;
        private bool terminal;
        private CancellationTokenSource? execution;
        public CancellationToken Link(CancellationToken token)
        {
            if (!owner) return token;
            execution = CancellationTokenSource.CreateLinkedTokenSource(token);
            if (!Active.TryAdd(row.Id, new LiveCommand(execution))) throw new InvalidOperationException("Command is already active.");
            return execution.Token;
        }
        public bool Cancel()
        {
            if (!Active.TryGetValue(row.Id, out var source)) return false;
            try { source.Cancellation.Cancel(); return true; } catch (ObjectDisposedException) { return false; }
        }
        public void Append(AgentStreamEvent value)
        {
            if (!owner || terminal || value.Type == "debug_trace") return;
            using var db = store._database.CopyNew();
            var entry = new AiChatCommandEvent { CommandId = row.Id, PayloadJson = JsonSerializer.Serialize(value, JsonOptions) };
            var outcome = value.Type switch { "completed" => "completed", "cancelled" => "cancelled", "error" => "unknown", _ => null };
            if (trackCanvasStarts && value.Type == "provider_request_started") AppendCanvasProviderStart(db, entry);
            else if (outcome == null) db.Insertable(entry).ExecuteCommand();
            else
            {
                // A reader observing a terminal command must also be able to read its final event.
                db.Ado.BeginTran();
                try
                {
                    db.Insertable(entry).ExecuteCommand();
                    db.Updateable<AiChatCommand>().SetColumns(x => x.Status == outcome).Where(x => x.Id == row.Id).ExecuteCommand();
                    db.Ado.CommitTran();
                    terminal = true;
                    store.NotifyActivity(project);
                }
                catch { db.Ado.RollbackTran(); throw; }
            }
            if (Active.TryGetValue(row.Id, out var live)) live.Notify();
        }

        private void AppendCanvasProviderStart(ISqlSugarClient db, AiChatCommandEvent entry)
        {
            long starts;
            db.Ado.BeginTran();
            try
            {
                var updated = db.Updateable<AiChatCommand>()
                    .SetColumns(x => x.ProviderStartCount == SqlFunc.IsNull(x.ProviderStartCount, 0L) + 1)
                    .Where(x => x.Id == row.Id).ExecuteCommand();
                if (updated != 1) throw new InvalidOperationException("The chat command for this provider start is unavailable.");
                starts = db.Queryable<AiChatCommand>().Where(x => x.Id == row.Id).Select(x => x.ProviderStartCount).First()!.Value;
                if (starts == 1 && row.ProviderStartCount == null)
                {
                    // Commands created before this counter used the same journal to record starts.
                    var historical = db.Queryable<AiChatCommandEvent>().Where(x => x.CommandId == row.Id &&
                        x.PayloadJson != null && x.PayloadJson.Contains("\"provider_request_started\""))
                        .Select(x => x.PayloadJson!).ToList().Count(IsProviderStart);
                    starts += historical;
                    if (historical != 0)
                        db.Updateable<AiChatCommand>().SetColumns(x => x.ProviderStartCount == starts).Where(x => x.Id == row.Id).ExecuteCommand();
                }
                db.Insertable(entry).ExecuteCommand();
                db.Ado.CommitTran();
            }
            catch { db.Ado.RollbackTran(); throw; }
            row.ProviderStartCount = starts;
            CanvasCollaborationMetrics.ProviderStarted(starts > 1);
        }

        private static bool IsProviderStart(string payload)
        {
            using var json = JsonDocument.Parse(payload);
            return json.RootElement.TryGetProperty("type", out var type) && type.ValueEquals("provider_request_started");
        }

        private void Finish(string status)
        {
            using var db = store._database.CopyNew();
            db.Updateable<AiChatCommand>().SetColumns(x => x.Status == status).Where(x => x.Id == row.Id).ExecuteCommand();
            terminal = true;
            store.NotifyActivity(project);
        }
        public async Task ReplayAsync(AgentStreamEventHandler emit, CancellationToken token)
        {
            long cursor = 0;
            while (true)
            {
                token.ThrowIfCancellationRequested();
                // Capture the wake-up before reading the durable cursor so a commit cannot fall in between.
                var changed = Active.TryGetValue(row.Id, out var live) ? live.WaitForChange() : null;
                AiChatCommand? current;
                List<AiChatCommandEvent> events;
                using (var db = store._database.CopyNew())
                {
                    current = db.Queryable<AiChatCommand>().InSingle(row.Id);
                    events = db.Queryable<AiChatCommandEvent>().Where(x => x.CommandId == row.Id && x.Id > cursor).OrderBy(x => x.Id).Take(256).ToList();
                }
                foreach (var item in events)
                {
                    var value = JsonSerializer.Deserialize<AgentStreamEvent>(item.PayloadJson!, JsonOptions)!;
                    await emit(value, token);
                    cursor = item.Id;
                    if (value.Type is "completed" or "error" or "cancelled") return;
                }
                if (events.Count > 0) continue;
                if (current == null || current.Status != "running" || current.InstanceId != InstanceId)
                {
                    await emit(new AgentStreamEvent
                    {
                        Type = "error",
                        Content = "运行已中断或结果待确认。请核对已有结果后发起新操作。",
                        Metadata = { ["outcome_unknown"] = true }
                    }, token);
                    return;
                }
                if (changed is null) await Task.Delay(250, token);
                else await changed.WaitAsync(token);
            }
        }
        public void Dispose()
        {
            if (!owner) return;
            try { if (!terminal) Finish("unknown"); }
            finally { if (Active.TryRemove(row.Id, out var live)) live.Notify(); execution?.Dispose(); }
        }
    }
}
