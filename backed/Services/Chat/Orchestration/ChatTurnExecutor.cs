using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Services.Memory;

namespace AiAgent.Backend.Services.Chat.Orchestration;

internal sealed class ChatTurnExecutor(IChatOrchestrator orchestrator, ChatTurnPreparation preparation,
    ChatRunFinalizer finalizer, IMemoryService memory, IChatDebugTraceStore debugTraceStore,
    ILogger<ChatTurnExecutor> logger, ChatCommandStore commands, ChatDeliveryService? deliveries = null,
    ChatPromptSuggestionService? promptSuggestions = null)
{
    public async Task<ChatCompleteResponse> CompleteAsync(ChatCompleteRequest request,
        Func<CancellationToken, Task<AuthenticatedUser>> authenticate, CancellationToken cancellationToken)
    {
        try { return await CompleteCore(request, authenticate, cancellationToken); }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception exception) when (string.Equals(request.Agent?.Trim(), "codex", StringComparison.OrdinalIgnoreCase))
        {
            var failure = CodexDiagnosticException.ForRequest(exception, request);
            logger.LogError("[CodexDiagnostic] Id={DiagnosticId} Stage={Stage} Code={Code} ExceptionType={ExceptionType}", failure.DiagnosticId, failure.Stage, failure.Code, exception.GetType().Name);
            throw failure;
        }
    }

    private async Task<ChatCompleteResponse> CompleteCore(ChatCompleteRequest request,
        Func<CancellationToken, Task<AuthenticatedUser>> authenticate, CancellationToken cancellationToken)
    {
        if (request.DeliveryIntent is not null || request.ResumeQueued) throw new ChatDeliveryException("消息投递需要使用聊天流接口。");
        if (!string.IsNullOrWhiteSpace(request.CommandId)) throw new InvalidOperationException("Command IDs require the streaming endpoint.");
        var trace = ChatDebugTrace.Create(request);
        trace?.Complete("backend_received");
        trace?.Start("auth_session_context");
        var user = await authenticate(cancellationToken);
        request.RuntimeUserId = user.Id;
        request.RuntimeUsername = user.Username;
        await preparation.PrepareAndRecordUserMessageAsync(user, request, cancellationToken);
        request.ServerMemoryContext = Reading.ReadingSession.IsReading(request.SessionId) ? "" : await memory.BuildPromptContextAsync(user, request, cancellationToken);
        trace?.Complete("auth_session_context");
        trace?.Start("request_started");
        trace?.Complete("request_started");
        trace?.Start("provider_request_started");
        var result = await orchestrator.CompleteAsync(request, cancellationToken);
        trace?.CompleteProvider();
        trace?.Start("persistence");
        await finalizer.SaveAsync(user, request, result, null, cancellationToken);
        trace?.Complete("persistence");
        trace?.Start("frontend_push");
        trace?.Complete("frontend_push");
        trace?.Complete("request_completed");
        result.DebugTrace = trace?.Events.ToList();
        await debugTraceStore.SaveAsync(user, request.SessionId, trace, cancellationToken);
        return result;
    }

    internal async Task RunAsync(AuthenticatedUser user, ChatCompleteRequest request, ChatDebugTrace? trace,
        AgentStreamEventHandler send,
        Func<CancellationToken, Task<AuthenticatedUser>>? refreshUser, CancellationToken cancellationToken,
        ChatDeliveryService.Reservation? reservation = null)
    {
        Task TraceAsync(AgentStreamEvent? value, CancellationToken token) =>
            value is null ? Task.CompletedTask : send(value, token);
        ChatCommandStore.Lease? command = null;
        ChatDeliveryService.Admission? delivery = null;
        CancellationTokenSource? deliveryCancellation = null;
        AgentStreamEvent? terminalError = null;
        var diagnosticStage = "codex_delivery_admission";
        async Task Emit(AgentStreamEvent value, CancellationToken token)
        {
            command?.Append(value);
            await send(value, token);
        }

        var output = new ChatProviderOutput(trace, Emit, batchText: request.Goal is null && !string.IsNullOrWhiteSpace(request.CommandId),
            publishProviderStart: request.CommandId?.StartsWith(ChatCommandStore.CanvasCollaborationCommandPrefix, StringComparison.Ordinal) == true);
        try
        {
            if (deliveries is not null)
                delivery = reservation is null
                    ? await deliveries.EnterAsync(user, request, Emit, cancellationToken, preparation.ResolveAttachmentsAsync)
                    : await deliveries.ClaimAsync(reservation, user, request, Emit, cancellationToken, preparation.ResolveAttachmentsAsync);
            if (delivery is not null && delivery.Kind != "execute")
            {
                await Emit(new AgentStreamEvent { Type = delivery.Kind switch { "steered" => "delivery_steered", "cancelled" => "cancelled", _ => "delivery_held" },
                    Content = delivery.Kind == "steered" ? "追加指令已投递给当前任务，等待 Agent 处理。" : delivery.Kind == "cancelled" ? "排队消息已取消，未执行。" : delivery.Kind == "uncertain" ? "本次投递结果待确认，请核对已有结果；不会自动重新执行。" : "排队消息已保留，等待显式恢复。" }, cancellationToken);
                return;
            }
            request.ResumeQueued = false;

            diagnosticStage = "codex_command_registration";
            var frozen = preparation.ResolveCanvasMaterials(user, request);
            command = (request.RecoverOnly || (request.Goal == null && !string.IsNullOrWhiteSpace(request.CommandId)))
                ? commands.Begin(request, user, frozen?.ProjectIds) : null;
            delivery?.Registered();
            if (command is { IsOwner: false })
            {
                await command.ReplayAsync(send, cancellationToken);
                return;
            }
            if (delivery is not null)
            {
                deliveryCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, delivery.Stop);
                cancellationToken = deliveryCancellation.Token;
                if (refreshUser is not null) user = await refreshUser(cancellationToken);
                else user = delivery.ExecutionUser ?? throw new UnauthorizedAccessException();
                request.RuntimeUsername = user.Username;
            }
            cancellationToken = command?.Link(cancellationToken) ?? cancellationToken;
            await Task.Yield(); // Release the dispatcher after the queue position and execution lease are known.
            if (delivery is not null) await Emit(new AgentStreamEvent { Type = "delivery_started" }, cancellationToken);
            diagnosticStage = "codex_turn_preparation";
            await preparation.PrepareAndRecordUserMessageAsync(user, request, cancellationToken, frozen);
            await Emit(new AgentStreamEvent { Type = "session_ready" }, cancellationToken);
            diagnosticStage = "codex_memory_context";
            request.ServerMemoryContext = Reading.ReadingSession.IsReading(request.SessionId) ? "" : await memory.BuildPromptContextAsync(user, request, cancellationToken);
            diagnosticStage = "codex_turn_dispatch";
            await TraceAsync(trace?.Complete("auth_session_context"), cancellationToken);
            await TraceAsync(trace?.Start("request_started"), cancellationToken);
            await TraceAsync(trace?.Complete("request_started"), cancellationToken);
            ChatCompleteResponse result;
            try { result = await orchestrator.CompleteStreamingAsync(request, output.ReceiveAsync, cancellationToken); }
            catch { await output.FlushAsync(); throw; }
            await output.CompleteProviderAsync(cancellationToken);
            diagnosticStage = "codex_turn_persistence";
            await TraceAsync(trace?.Start("persistence"), cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            // Once finalization starts, finish history and accounting together even if Stop races it.
            if (delivery is not null) cancellationToken = CancellationToken.None;
            await finalizer.SaveAsync(user, request, result, output, cancellationToken);
            await TraceAsync(trace?.Complete("persistence"), cancellationToken);
            await TraceAsync(trace?.Start("frontend_push"), cancellationToken);
            await TraceAsync(trace?.Complete("frontend_push"), cancellationToken);
            await TraceAsync(trace?.Complete("request_completed"), cancellationToken);
            await debugTraceStore.SaveAsync(user, request.SessionId, trace, CancellationToken.None);
            var completed = new AgentStreamEvent { Type = "completed" };
            if (request.SavedAssistantMessageId is long messageId)
            {
                completed.Metadata["assistant_message_id"] = messageId;
                if (promptSuggestions?.Remember(request, user, messageId) == true) completed.Metadata["prompt_suggestion_available"] = true;
            }
            await Emit(completed, cancellationToken);
            if (delivery is not null) delivery.Succeeded = true;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            if (output.ProviderStarted) await TraceAsync(trace?.CancelProvider(), CancellationToken.None);
            await TraceAsync(trace?.Cancel("request_completed"), CancellationToken.None);
            await debugTraceStore.SaveAsync(user, request.SessionId, trace, CancellationToken.None);
            if (delivery?.Stop.IsCancellationRequested == true && command is { IsOwner: true })
                await Emit(new AgentStreamEvent { Type = "cancelled", Content = "任务已停止。" }, CancellationToken.None);
        }
        catch (Exception exception)
        {
            var clientException = exception;
            if (exception is not ChatDeliveryException && string.Equals(request.Agent?.Trim(), "codex", StringComparison.OrdinalIgnoreCase))
            {
                var failure = CodexDiagnosticException.ForRequest(exception, request, diagnosticStage);
                logger.LogError("[CodexDiagnostic] Id={DiagnosticId} Stage={Stage} Code={Code} ExceptionType={ExceptionType}", failure.DiagnosticId, failure.Stage, failure.Code, exception.GetType().Name);
                await TraceAsync(trace?.ReportCodexFailure(failure), CancellationToken.None);
                clientException = failure;
            }
            if (output.ProviderStarted) await TraceAsync(trace?.FailProvider("request_failed"), CancellationToken.None);
            await TraceAsync(trace?.Fail("request_completed", "request_failed"), CancellationToken.None);
            await debugTraceStore.SaveAsync(user, request.SessionId, trace, CancellationToken.None);
            terminalError = new AgentStreamEvent
            {
                Type = "error",
                Content = ChatExecutionErrors.ToClientError(clientException, request)
            };
            command?.Append(terminalError);
        }
        finally
        {
            try { command?.Dispose(); }
            finally { deliveryCancellation?.Dispose(); if (delivery is not null) await delivery.DisposeAsync(); }
        }
        // An observer can submit its next turn as soon as it receives the error.
        if (terminalError is not null) await send(terminalError, CancellationToken.None);
    }
}
