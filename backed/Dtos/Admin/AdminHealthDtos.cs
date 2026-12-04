namespace AiAgent.Backend.Dtos.Admin;

internal sealed record AdminHealthSnapshotDto(
    DateTimeOffset SampledAtUtc, DatabaseHealthDto Database, DeliveryHealthDto Delivery, RuntimeHealthDto Runtime);

internal sealed record DatabaseHealthDto(string Status, DateTimeOffset CheckedAtUtc, double? ElapsedMs);

internal sealed record RuntimeHealthDto(string Build, string Framework, long UptimeSeconds,
    long WorkingSetBytes, long ManagedMemoryBytes, int LogicalProcessors, long ThreadPoolPendingWorkItems);

internal sealed record DeliveryHealthDto(int WindowMinutes, int Waiting, int Running,
    DeliveryOutcomesDto Outcomes, DeliveryLatencyDto Start, DeliveryLatencyDto FirstContent,
    DeliveryLatencyDto Completion, DeliveryMinuteDto[] Minutes);

internal sealed record DeliveryOutcomesDto(long Completed, long Failed, long Cancelled, long Held, long Steered, long Interrupted);

internal sealed record DeliveryLatencyDto(long Samples, int? P50Ms, int? P95Ms, int? P99Ms);

internal sealed record DeliveryMinuteDto(DateTimeOffset MinuteUtc, long Completed, long Failed);
