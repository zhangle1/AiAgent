export type DeliveryLatency = {
  samples: number;
  p50_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
};

export type DeliveryMinute = { minute_utc: string; completed: number; failed: number };

export type AdminHealthSnapshot = {
  sampled_at_utc: string;
  database: {
    status: "reachable" | "unavailable" | "unconfigured";
    checked_at_utc: string;
    elapsed_ms: number | null;
  };
  delivery: {
    window_minutes: number;
    waiting: number;
    running: number;
    outcomes: {
      completed: number;
      failed: number;
      cancelled: number;
      held: number;
      steered: number;
      interrupted: number;
    };
    start: DeliveryLatency;
    first_content: DeliveryLatency;
    completion: DeliveryLatency;
    minutes: DeliveryMinute[];
  };
  runtime: {
    build: string;
    framework: string;
    uptime_seconds: number;
    working_set_bytes: number;
    managed_memory_bytes: number;
    logical_processors: number;
    thread_pool_pending_work_items: number;
  };
};
