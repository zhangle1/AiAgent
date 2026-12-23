import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const tools = process.env.ADMIN_TEST_TOOLS;
const require = tools ? createRequire(path.join(tools, "package.json")) : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ executablePath: process.env.ADMIN_TEST_BROWSER });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const requests = [];
  let status = 200;
  let empty = false;
  const now = "2026-12-09T08:09:00Z";
  const outcomes = { completed: 24, failed: 3, cancelled: 1, held: 2, steered: 3, interrupted: 0 };
  const latency = { samples: 24, p50_ms: 250, p95_ms: 1000, p99_ms: 2000 };
  await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    let body = [];
    if (url.pathname.endsWith("/auth/status")) body = { authenticated: true, is_admin: true, username: "fixture", role: "admin", user_id: "fixture" };
    else if (url.pathname === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN" } };
    else if (url.pathname.endsWith("/sessions/project-preferences")) body = { preferences: [] };
    else if (url.pathname.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "recent" };
    else if (url.pathname.endsWith("/sessions/list")) body = { sessions: [] };
    else if (url.pathname === "/api/v1/admin/health") body = {
      sampled_at_utc: now,
      database: { status: "reachable", checked_at_utc: now, elapsed_ms: 2 },
      delivery: { window_minutes: 15, waiting: 0, running: 1, outcomes, start: latency, first_content: latency, completion: latency,
        minutes: [{ minute_utc: now, completed: 2, failed: 0 }] },
      runtime: { build: "fixture.1", framework: ".NET fixture", uptime_seconds: 30, working_set_bytes: 134217728, managed_memory_bytes: 33554432,
        logical_processors: 2, thread_pool_pending_work_items: 0 },
    };
    else if (url.pathname === "/api/v1/admin/health/history") {
      const period = url.searchParams.get("period");
      const through = url.searchParams.get("through") ?? "2026-12-09";
      requests.push({ period, through });
      if (status !== 200) return route.fulfill({ status, json: { message: "Fixture error" } });
      const periodStart = period === "day" ? through : period === "month" ? "2026-12-01" : "2026-01-01";
      body = { period, from_date: "2026-01-01", through_date: through, today: "2026-12-09", latest_observation_utc: empty ? null : `${through}T08:09:00Z`,
        periods: empty ? [] : [{ period_start: periodStart, recorded_days: 4, outcomes, start: latency, first_content: latency, completion: latency,
          database_reachable: 19, database_unavailable: 1, database_unconfigured: 0, database_mean_ms: 4,
          waiting_peak: 3, running_peak: 5, runtime_samples: 20, working_set_peak_bytes: 157286400, managed_memory_peak_bytes: 50331648, thread_pool_pending_peak: 8 }] };
    }
    await route.fulfill({ json: body });
  });

  await page.goto(`${process.env.ADMIN_TEST_URL ?? "http://127.0.0.1:3796"}/settings/admin/health`);
  await page.getByRole("link", { name: "历史汇总" }).click();
  const table = page.getByRole("table", { name: "系统健康度历史汇总" });
  await table.getByRole("rowheader", { name: "2026-12-09", exact: true }).waitFor();
  assert.match(await table.innerText(), /95%/);
  assert.match(await table.innerText(), /10%/);
  await page.getByRole("button", { name: "按月", exact: true }).click();
  await table.getByRole("rowheader", { name: "2026-12", exact: true }).waitFor();
  await page.getByRole("button", { name: "按年", exact: true }).click();
  await table.getByRole("rowheader", { name: "2026", exact: true }).waitFor();
  await table.getByRole("button", { name: "明细", exact: true }).click();
  await page.getByText("4 天 · 20 次进程采样", { exact: true }).waitFor();
  assert.deepEqual([...new Set(requests.map(request => request.period))], ["day", "month", "year"]);

  await page.getByLabel("截至日期").fill("2026-12-01");
  await page.getByText(/北京时间 2026-01-01 至 2026-12-01/).waitFor();
  assert.deepEqual(requests.at(-1), { period: "year", through: "2026-12-01" });
  const artifacts = process.env.ADMIN_TEST_ARTIFACTS;
  if (artifacts) {
    await mkdir(artifacts, { recursive: true });
    await page.locator("#health-history").screenshot({ path: path.join(artifacts, "health-history.png") });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator("#health-history").evaluate(element => element.scrollWidth <= element.clientWidth), true);

  status = 500;
  await page.getByRole("button", { name: "按天", exact: true }).click();
  await page.getByText("暂时无法读取历史记录。", { exact: true }).waitFor();
  status = 200;
  empty = true;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByText("这个时间范围内暂无已保存的记录。", { exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);
  console.log("PASS: admin health history day/month/year, date filter, details, mobile overflow and retry.");
} finally {
  await browser.close();
}
