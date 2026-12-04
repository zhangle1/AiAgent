using System.Diagnostics;
using System.Diagnostics.Metrics;
using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Services.Chat.Orchestration;

// One sample per milestone of the original submission. Replays and queue heartbeats
// must not inflate the latency distribution. No text, account or command ID is exported.
internal sealed class ChatDeliveryProbe(long start, ChatDebugTrace? trace, ChatDeliveryHealth? health, bool canvas)
{
    private static readonly Meter Meter = new("AiAgent.Chat.Orchestration");
    private static readonly Histogram<double> Elapsed = Meter.CreateHistogram<double>("aiagent.chat.delivery.elapsed", "ms");
    private bool firstText;
    private bool started;
    private DeliveryOutcome outcome = DeliveryOutcome.Interrupted;
    private readonly CanvasCollaborationMetrics.Delivery? canvasDelivery = canvas ? new() : null;

    internal static ChatDeliveryProbe? Create(long start, bool owner, ChatDebugTrace? trace, ChatDeliveryHealth? health = null, bool canvas = false) =>
        owner && (Elapsed.Enabled || trace != null || health != null || canvas) ? new(start, trace, health, canvas) : null;

    internal void Finish(bool bookkeepingFailed = false)
    {
        health?.Finished(started, bookkeepingFailed ? DeliveryOutcome.Failed : outcome);
    }

    internal void Observe(string type, bool hasText = false)
    {
        canvasDelivery?.Observe(type, hasText);
        if (!firstText && hasText && type is ("content" or "done"))
        {
            firstText = true;
            Record("first_content", DeliveryStage.FirstContent);
        }
        switch (type)
        {
            case "delivery_accepted":
                health?.Accepted();
                Record("accepted");
                break;
            case "delivery_started" when !started:
                started = true;
                Record("started", DeliveryStage.Start);
                break;
            case "done":
                Record("provider_done");
                break;
            case "completed":
                outcome = DeliveryOutcome.Completed;
                Record(type, DeliveryStage.Completion);
                break;
            case "cancelled":
                outcome = DeliveryOutcome.Cancelled;
                Record(type);
                break;
            case "error":
                outcome = DeliveryOutcome.Failed;
                Record(type);
                break;
            case "delivery_held":
                outcome = DeliveryOutcome.Held;
                Record(type);
                break;
            case "delivery_steered":
                outcome = DeliveryOutcome.Steered;
                Record(type);
                break;
        }
    }

    private void Record(string stage, DeliveryStage? milestone = null)
    {
        var elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        if (milestone is { } measured) health?.Observe(measured, elapsed);
        Elapsed.Record(elapsed, new KeyValuePair<string, object?>("stage", stage));
        // The existing debug trace is saved during finalization, before terminal delivery.
        if (stage is "accepted" or "started" or "first_content" or "provider_done")
            trace?.Complete("delivery_probe_" + stage);
    }
}
