using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace AiAgent.Backend.Services.WorkCanvas;

internal static class CanvasCollaborationMetrics
{
    internal const string MeterName = "AiAgent.WorkCanvas.Collaboration";
    private static readonly Meter Meter = new(MeterName);
    private static readonly Histogram<double> Duration = Meter.CreateHistogram<double>("aiagent.canvas.collaboration.duration", "ms");
    private static readonly Counter<long> Recovery = Meter.CreateCounter<long>("aiagent.canvas.collaboration.recovery");
    private static readonly Counter<long> Deliveries = Meter.CreateCounter<long>("aiagent.canvas.collaboration.deliveries");
    private static readonly Counter<long> ProviderStarts = Meter.CreateCounter<long>("aiagent.canvas.collaboration.provider_starts");

    internal static void ApprovalCommitted(long started) => Elapsed("approval_receipt", started);

    internal static void TaskClaimed(DateTime readyAt, DateTime claimedAt) =>
        Duration.Record(Math.Max(0, (claimedAt - readyAt).TotalMilliseconds), new KeyValuePair<string, object?>("stage", "canvas_queue"));

    internal static void Reconciled(string status) => Recovery.Add(1,
        new KeyValuePair<string, object?>("outcome", status is "uncertain" or "held" ? status : "confirmed"));

    internal static void Submitted(bool owner) => Deliveries.Add(1,
        new KeyValuePair<string, object?>("outcome", owner ? "admitted" : "duplicate_blocked"));

    internal static void ProviderStarted(bool repeated)
    {
        Deliveries.Add(1, new KeyValuePair<string, object?>("outcome", "provider_started"));
        ProviderStarts.Add(1, new KeyValuePair<string, object?>("outcome", repeated ? "repeated" : "first"));
    }

    private static void Elapsed(string stage, long started) => Duration.Record(Stopwatch.GetElapsedTime(started).TotalMilliseconds,
        new KeyValuePair<string, object?>("stage", stage));

    // This observer belongs to the original delivery, before any browser observer or replay.
    internal sealed class Delivery
    {
        private long? acceptedAt;
        private long? waitingAt;
        private long? providerAt;
        private bool firstContent;
        private bool started;

        internal void Observe(string type, bool hasText)
        {
            switch (type)
            {
                case "delivery_accepted":
                    acceptedAt ??= Stopwatch.GetTimestamp();
                    break;
                case "delivery_started" when !started:
                    started = true;
                    if (acceptedAt is long accepted) Elapsed("chat_queue", accepted);
                    break;
                case "provider_request_started" when providerAt == null:
                    providerAt = Stopwatch.GetTimestamp();
                    if (waitingAt is long waiting) Elapsed("provider_capacity_wait", waiting);
                    break;
                case "provider_waiting" when providerAt == null:
                    waitingAt ??= Stopwatch.GetTimestamp();
                    break;
                case "content" or "done" when !firstContent && hasText && providerAt is long provider:
                    firstContent = true;
                    Elapsed("provider_first_content", provider);
                    break;
            }
        }
    }
}
