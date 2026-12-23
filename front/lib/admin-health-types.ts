export type DeliveryLatency = {
  samples: number;
  p50_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
};

export type DeliveryMinute = { minute_utc: string; completed: number; failed: number };

export type DeliveryOutcomes = {
  completed: number;
  failed: number;
  cancelled: number;
  held: number;
  steered: number;
  interrupted: number;
};

export type HealthHistoryPeriod = "day" | "month" | "year";

export type AdminHealthPeriod = {
  period_start: string;
  recorded_days: number;
  outcomes: DeliveryOutcomes;
  start: DeliveryLatency;
  first_content: DeliveryLatency;
  completion: DeliveryLatency;
  database_reachable: number;
  database_unavailable: number;
  database_unconfigured: number;
  database_mean_ms: number | null;
  waiting_peak: number;
  running_peak: number;
  runtime_samples: number;
  working_set_peak_bytes: number;
  managed_memory_peak_bytes: number;
  thread_pool_pending_peak: number;
};

export type AdminHealthHistory = {
  period: HealthHistoryPeriod;
  from_date: string;
  through_date: string;
  today: string;
  latest_observation_utc: string | null;
  periods: AdminHealthPeriod[];
};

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
    outcomes: DeliveryOutcomes;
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
