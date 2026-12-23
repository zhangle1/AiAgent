import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const require = process.env.GOAL_TEST_TOOLS
  ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json"))
  : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const base = process.env.PERFORMANCE_MONITOR_TEST_URL ?? "http://127.0.0.1:13782";
const origin = new URL(base).origin;
const now = Math.floor(Date.now() / 1000);
const sql = "SELECT fixture_value FROM fixture_table";
const markdown = "# 性能排查报告\n\n## SQL 原文\n\n    " + sql;
const cachedSql = "SELECT short_fixture FROM orders";
let longReport = false;
const uploads = [];
const cacheReport = "# 性能排查报告\n\n## 已完成 SQL（计划缓存）\n\n    " + cachedSql;
const errors = [];
const sent = [];
const reportRequests = [];
const connectionTests = [];
const discoveries = [];
const sampling = [];
let savedForm;
let instance;
let shortOnly = false;
const sampleWindows = [];

async function fixture(viewport, role) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
  await page.route("**/api/**", async route => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    let json = [];
    if (pathname === "/api/v1/auth/status") json = { authenticated: true, user_id: role, username: role, role, is_admin: role === "admin" };
    else if (pathname === "/api/v1/work-canvases") json = { canvases: [] };
    else if (pathname.endsWith("/task-center/list")) json = { summary: { total: 0, queued: 0, processing: 0, completed: 0, failed: 0, cancelled: 0 }, tasks: [] };
    else if (pathname.endsWith("/settings/ui")) json = { language: "zh-CN", theme: "light" };
    else if (pathname.endsWith("/settings")) json = { ui: { language: "zh-CN", theme: "light", preferred_agent: "codex" } };
    else if (pathname.endsWith("/sessions/list")) json = { sessions: [] };
    else if (pathname.endsWith("/sessions/sidebar-preference")) json = { project_sort_mode: "recent" };
    else if (pathname.endsWith("/sessions/project-preferences")) json = { preferences: [] };
    else if (pathname.endsWith("/agent-providers/environments")) json = [{ id: "codex", name: "Codex", installed: true, chat_supported: true }];
    else if (pathname.endsWith("/codex-model-policy")) json = {
      models: [{ id: "fixture", name: "Fixture Codex", is_builtin: true, image_input: "none", reasoning_efforts: [] }],
      allowed_model_ids: ["fixture"], default_model_id: "fixture", allow_chat_model_override: true, profile_models: [],
    };
    else if (pathname.endsWith("/image-ocr-policy")) json = { enabled: false };
    else if (pathname.endsWith("/code-repositories/projects")) json = [
      { id: 7, name: "fixture", display_name: "项目甲" },
      { id: 8, name: "other", display_name: "项目乙" },
    ];
    else if (pathname.endsWith("/performance-monitor/window")) {
      const rows = ["fixture", "archive"].map((database, i) => ({
        database, sid: i + 1, key: "session-" + i, fingerprint: "same-sql", sql, seconds: 42,
        program: "Fixture", blocker: 0, wait: "", waitSeconds: 0, reliable: true, original: true,
      }));
      const end = new URL(route.request().url()).searchParams.get("end");
      sampleWindows.push(end);
      const recentSql = { at: now, rows: ["fixture", "archive"].map(database => ({
        database, sql: "SELECT short_" + database + " FROM orders", startedAt: now - 2, executions: 12,
        elapsedMs: 4.25, cpuMs: 1.1, logicalReads: 16, truncated: false,
      })) };
      json = { points: [{ at: now, active: shortOnly ? 0 : 2, slow: 0, blocked: 0, longest: 0 }],
        frame: { at: now, rows: shortOnly ? [] : rows, chains: [], recentSql: shortOnly ? recentSql : null }, events: [] };
    }
    else if (pathname.endsWith("/performance-monitor/targets")) {
      // A delayed instance list must not reset the diagnosis form after the user picks a log.
      if (instance && page.url().includes("view=diagnostics")) await new Promise(resolve => setTimeout(resolve, 300));
      json = instance && role === "admin" ? [instance] : [];
    }
    else if (pathname.endsWith("/performance-monitor/targets/databases")) {
      discoveries.push(route.request().postDataJSON());
      json = ["fixture", "archive", "业务 库", "master"];
    }
    else if (pathname.endsWith("/performance-monitor/targets/add") || pathname.endsWith("/performance-monitor/targets/update")) {
      savedForm = { ...route.request().postDataJSON(), password: "" };
      instance = { id: "one", name: savedForm.name, projectId: savedForm.projectId, databases: savedForm.databases,
        engine: savedForm.engine, hostId: savedForm.hostId, warn: 30, critical: 120, paused: instance?.paused ?? false };
      json = instance;
    }
    else if (pathname.endsWith("/performance-monitor/targets/one/edit")) json = savedForm;
    else if (pathname.endsWith("/performance-monitor/targets/one/sampling")) {
      const { paused } = route.request().postDataJSON();
      sampling.push(paused);
      instance = { ...instance, paused };
      json = instance;
    }
    else if (pathname.endsWith("/performance-monitor/targets/test")) {
      const incoming = route.request().postDataJSON();
      connectionTests.push(incoming);
      if (!incoming.trustServerCertificate && !incoming.certificateHost) return route.fulfill({
        status: 400, json: { stage: "tls", message: "证书链不受信任（0x80090325）。请安装可信 CA 链。" },
      });
      json = { id: "test", name: "Fixture SQL Server" };
    }
    else if (pathname.endsWith("/performance-monitor/profile")) json = { login: role, role, seconds: 5, provider: "SQLite" };
    else if (pathname.endsWith("/performance-monitor/branding")) json = { name: "观脉" };
    else if (pathname.endsWith("/performance-monitor/diagnostics/sources")) json = {
      provider: "SQLite", hosts: [], logs: [{ id: "database/fixture", first: now - 12, last: now }], ai: false,
    };
    else if (pathname.endsWith("/performance-monitor/diagnostics/period")) json = {
      filter: route.request().postDataJSON(), name: "Fixture SQL Server", warn: 30, from: "", to: "", notes: [],
      buckets: [], longestRuns: [], ranks: [], texts: {}, markdown,
    };
    else if (pathname.endsWith("/performance-monitor/diagnostics/query")) {
      const filter = route.request().postDataJSON();
      const groups = filter.targetId ? [{
        id: "cache-123", sql: cachedSql, source: "项目甲 / fixture", original: true, samples: 2, observed: 0,
        executions: 120, programs: [], cache: { database: "fixture", startedAt: now - 5, peakMs: 4.25,
          elapsedMs: 2.5, cpuMs: 1.1, logicalReads: 16, truncated: false },
      }] : [];
      json = { brief: "# 脱敏摘要", result: { filter, frames: 334, failures: 0, maxBlocked: 0,
        hosts: [], logs: [], slow: [], groups, resources: [] } };
    }
    else if (pathname.endsWith("/performance-monitor/diagnostics/export")) {
      reportRequests.push(route.request().postDataJSON());
      const body = reportRequests.at(-1).targetId && !reportRequests.at(-1).source ? cacheReport : markdown;
      return route.fulfill({ contentType: "text/markdown; charset=utf-8", body: longReport ? body.repeat(3000) : body });
    }
    else if (pathname.endsWith("/chat/attachments/files") && method === "POST") {
      uploads.push(route.request().postDataBuffer().toString("utf8"));
      json = { id: "fixture-md", file_name: "diagnostics-fixture.md", kind: "document", content_type: "text/markdown",
        size_bytes: uploads.at(-1).length, extraction_status: "ready" };
    }
    if (method === "POST" && /^\/api\/v1\/chat\/(stream|send|goal)/.test(pathname)) sent.push(pathname);
    return route.fulfill({ json });
  });
  return page;
}

async function verifyMonitorPanel(page) {
  const panel = page.locator("#workspace-sidebar-panel");
  const nav = panel.getByRole("navigation", { name: "性能监测菜单" });
  await nav.waitFor();
  assert.equal(await panel.getByRole("heading", { name: "性能监测", exact: true }).count(), 1);
  assert.equal(await panel.getByRole("region", { name: "会话记录" }).count(), 0);
  assert.equal(await panel.getByRole("region", { name: "Bots" }).count(), 0);
  assert.equal(await panel.getByRole("searchbox").count(), 0);
  assert.equal(await panel.getByRole("textbox", { name: "搜索项目" }).count(), 0);
  assert.equal(await panel.getByRole("button", { name: /新聊天|处理码云任务|搜索项目和会话/ }).count(), 0);
  return nav;
}

try {
  const desktop = await fixture({ width: 1440, height: 900 }, "admin");
  await desktop.goto(origin + "/chat");
  await desktop.getByRole("region", { name: "Bots" }).waitFor();
  await desktop.getByRole("textbox", { name: "搜索项目" }).waitFor();
  const rail = desktop.getByRole("navigation", { name: "工作台导航" });
  assert.equal(await rail.getByRole("link", { name: /^(知识中心|任务中心)$/ }).count(), 0);
  await desktop.getByRole("button", { name: "性能监测", exact: true }).click();
  const menu = desktop.getByRole("navigation", { name: "性能监测菜单" });
  assert.equal(await menu.getByRole("link").count(), 10);
  await menu.getByRole("link", { name: "日志与 AI 诊断" }).click();
  await desktop.getByRole("heading", { name: "日志与 AI 诊断" }).waitFor();
  await verifyMonitorPanel(desktop);
  assert.equal(await menu.getByRole("link", { name: "日志与 AI 诊断" }).getAttribute("aria-current"), "page");
  const groups = menu.getByRole("region");
  assert.deepEqual(await groups.evaluateAll(items => items.map(item => item.getAttribute("aria-label"))),
    ["监测配置", "实时观测", "回放与诊断"]);
  const configuration = menu.getByRole("region", { name: "监测配置" });
  assert.deepEqual(await configuration.getByRole("link").allTextContents(), ["实例管理", "系统设置"]);
  await configuration.getByRole("link", { name: "实例管理" }).click();
  await desktop.getByRole("heading", { name: "实例管理", level: 1 }).waitFor();
  await desktop.getByRole("button", { name: "添加实例" }).click();
  const connect = desktop.getByRole("dialog", { name: "新建连接" });
  await connect.getByRole("searchbox", { name: "搜索数据库类型" }).waitFor();
  await connect.getByRole("button", { name: /^SQL Server/ }).click();
  await connect.getByRole("button", { name: "下一步" }).click();
  const sqlForm = desktop.getByRole("dialog", { name: "连接设置 · SQL Server" });
  const connection = sqlForm.getByRole("group", { name: "实例连接" });
  const security = sqlForm.getByRole("group", { name: "账号与安全" });
  const monitoring = sqlForm.getByRole("group", { name: "监测设置" });
  const trust = security.getByRole("checkbox", { name: /信任服务器证书/ });
  assert.equal(await trust.isChecked(), false);
  await connection.getByLabel("实例名称").fill("Fixture SQL Server");
  await connection.getByLabel("服务器地址").fill("192.0.2.10");
  await connection.getByLabel("所属项目").selectOption("7");
  await security.getByLabel("监控账号").fill("reader");
  await security.getByLabel("密码", { exact: true }).fill("fixture-password");
  assert.equal(discoveries.length, 0);
  await security.getByLabel("密码", { exact: true }).blur();
  const databases = sqlForm.getByRole("group", { name: /监测数据库/ });
  await databases.getByRole("checkbox", { name: "fixture" }).check();
  assert.equal(discoveries[0].projectId, 7);
  await databases.getByLabel("数据库名").fill("arch");
  await databases.getByRole("checkbox", { name: "archive" }).check();
  await databases.getByLabel("数据库名").fill("");
  assert.equal(await databases.getByRole("checkbox", { name: "fixture" }).isChecked(), true);
  const probeId = monitoring.getByLabel("探针主机 ID（选填）");
  await probeId.fill("公司ai服务器");
  await sqlForm.getByRole("button", { name: "测试连接" }).click();
  await sqlForm.getByRole("alert").filter({ hasText: "字段校验失败" }).waitFor();
  assert.equal(await probeId.getAttribute("aria-invalid"), "true");
  await monitoring.getByText(/探针主机 ID 仅支持英文字母/).waitFor();
  assert.equal(connectionTests.length, 0);
  await probeId.fill("");
  await sqlForm.getByRole("button", { name: "测试连接" }).click();
  await sqlForm.getByRole("alert").filter({ hasText: "TLS 证书校验失败" }).waitFor();
  await sqlForm.getByText(/证书链不受信任（0x80090325）/).waitFor();
  assert.equal(connectionTests.length, 1);
  assert.equal(connectionTests[0].trustServerCertificate, false);
  assert.deepEqual(connectionTests[0].databases, ["fixture", "archive"]);
  await probeId.fill("fixture-host");
  assert.equal(await security.getByLabel("证书主机名（选填）").inputValue(), "");
  if (process.env.PERFORMANCE_MONITOR_CONNECTION_SCREENSHOT) await desktop.screenshot({ path: process.env.PERFORMANCE_MONITOR_CONNECTION_SCREENSHOT });
  await security.getByLabel("证书主机名（选填）").fill("sql01.example.test");
  await sqlForm.getByRole("button", { name: "测试连接" }).click();
  await sqlForm.getByText("连接、会话可见性和 SQL 明细权限检测通过").waitFor();
  assert.equal(connectionTests.length, 2);
  assert.equal(connectionTests[1].address, "192.0.2.10");
  assert.equal(connectionTests[1].certificateHost, "sql01.example.test");
  assert.equal(connectionTests[1].hostId, "fixture-host");
  await security.getByLabel("证书主机名（选填）").fill("");
  await trust.check();
  assert.equal(await security.getByLabel("证书主机名（选填）").count(), 0);
  await sqlForm.getByRole("button", { name: "测试连接" }).click();
  await sqlForm.getByText("连接、会话可见性和 SQL 明细权限检测通过").waitFor();
  assert.equal(connectionTests[2].trustServerCertificate, true);
  await desktop.setViewportSize({ width: 390, height: 844 });
  assert.equal(await sqlForm.evaluate(element => element.scrollWidth > element.clientWidth), false);
  await desktop.setViewportSize({ width: 1440, height: 900 });
  await sqlForm.getByRole("button", { name: "验证并接入" }).click();
  const instanceRow = desktop.getByRole("row").filter({ hasText: "Fixture SQL Server" });
  await instanceRow.getByText("项目甲").waitFor();
  assert.deepEqual(savedForm.databases, ["fixture", "archive"]);
  assert.equal(savedForm.projectId, 7);
  assert.equal(savedForm.trustServerCertificate, true);
  await desktop.getByLabel("筛选项目").selectOption("8");
  await desktop.getByText("暂未接入数据库实例").waitFor();
  await desktop.getByLabel("筛选项目").selectOption("7");
  await instanceRow.getByRole("button", { name: "暂停采集" }).click();
  await instanceRow.getByText("已暂停").waitFor();
  const requestsBeforeEdit = discoveries.length;
  await instanceRow.getByRole("button", { name: "编辑" }).click();
  const editor = desktop.getByRole("dialog", { name: "编辑实例 · SQL Server" });
  await editor.getByText("采集已暂停，可手动检索。").waitFor();
  assert.equal(await editor.getByLabel("所属项目").inputValue(), "7");
  assert.equal(await editor.getByLabel("密码", { exact: true }).inputValue(), "");
  assert.equal(await editor.getByRole("checkbox", { name: "archive" }).isChecked(), true);
  assert.equal(discoveries.length, requestsBeforeEdit);
  await editor.getByRole("button", { name: "检索数据库" }).click();
  await editor.getByRole("checkbox", { name: "业务 库" }).check();
  await editor.getByRole("button", { name: "验证并保存" }).click();
  await instanceRow.getByText(/3 个库/).waitFor();
  assert.deepEqual(savedForm.databases, ["fixture", "archive", "业务 库"]);
  await instanceRow.getByRole("button", { name: "恢复采集" }).click();
  await instanceRow.getByText("已启用").waitFor();
  assert.deepEqual(sampling, [true, false]);
  await instanceRow.getByRole("button", { name: "暂停采集" }).click();
  await instanceRow.getByText("已暂停").waitFor();
  await menu.getByRole("link", { name: "实时 SQL" }).click();
  await desktop.getByText("采集已暂停", { exact: true }).waitFor();
  await desktop.getByLabel("筛选数据库").waitFor();
  assert.match(await desktop.getByLabel("监测实例").innerText(), /项目甲.*3 个库.*已暂停/);
  await desktop.getByLabel("筛选项目").selectOption("0");
  await desktop.getByRole("button", { name: "合并相同 SQL" }).click();
  const liveRows = desktop.locator("table.live-requests tbody tr");
  assert.equal(await liveRows.count(), 2);
  await desktop.getByLabel("筛选数据库").selectOption("archive");
  assert.equal(await liveRows.count(), 1);
  assert.match(await liveRows.first().innerText(), /archive/);
  await desktop.getByLabel("筛选项目").selectOption("8");
  await desktop.getByText(/暂无已接入的数据库实例/).waitFor();
  await desktop.getByLabel("筛选项目").selectOption("7");
  await desktop.getByLabel("筛选数据库").waitFor();
  shortOnly = true;
  await desktop.getByRole("button", { name: "恢复采集" }).click();
  await desktop.getByText("SELECT short_fixture FROM orders", { exact: true }).waitFor({ timeout: 5000 });
  await desktop.getByLabel("筛选数据库").selectOption("archive");
  assert.equal(await desktop.getByText("SELECT short_fixture FROM orders", { exact: true }).count(), 0);
  await desktop.getByText("SELECT short_archive FROM orders", { exact: true }).click();
  await desktop.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
  await desktop.getByRole("button", { name: /查看慢 SQL 与执行计划/ }).click();
  assert.equal(await desktop.getByLabel("诊断数据库").inputValue(), "archive");
  await menu.getByRole("link", { name: "监测总览" }).click();
  await desktop.getByText("SELECT short_fixture FROM orders", { exact: true }).waitFor();
  const frozenWindow = desktop.waitForResponse(r => r.url().includes("window?") && r.url().includes("end="));
  await desktop.getByRole("button", { name: /仅冻结当前页面/ }).click();
  await desktop.getByText("已冻结刷新").waitFor();
  await desktop.getByText(/当前显示历史快照/).waitFor();
  await frozenWindow;
  assert.ok(sampleWindows.at(-1));
  if (process.env.PERFORMANCE_RECENT_SCREENSHOT) await desktop.screenshot({ path: process.env.PERFORMANCE_RECENT_SCREENSHOT, fullPage: true });
  const liveWindow = desktop.waitForResponse(r => r.url().includes("window?") && !r.url().includes("end="));
  await desktop.getByRole("button", { name: "返回当前" }).click();
  await liveWindow;
  assert.equal(sampleWindows.at(-1), null);
  await desktop.getByText("已冻结刷新").waitFor({ state: "detached" });
  await desktop.getByRole("button", { name: "暂停采集" }).click();
  await desktop.getByText("采集已暂停", { exact: true }).waitFor();
  await menu.getByRole("link", { name: "时段分析" }).click();
  await desktop.getByRole("heading", { name: "时段分析" }).waitFor();
  await desktop.getByRole("option", { name: /项目甲.*3 个库.*已暂停/ }).waitFor({ state: "attached" });
  if (process.env.PERFORMANCE_MONITOR_TEST_SCREENSHOT) await desktop.screenshot({ path: process.env.PERFORMANCE_MONITOR_TEST_SCREENSHOT });
  await menu.getByRole("link", { name: "日志与 AI 诊断" }).click();
  await desktop.getByRole("option", { name: /项目甲.*3 个库.*已暂停/ }).waitFor({ state: "attached" });
  const done = desktop.getByRole("button", { name: /已完成 SQL 1/ });
  await done.waitFor();
  await desktop.getByText(cachedSql, { exact: true }).waitFor();
  assert.equal(await done.getAttribute("class"), "active");
  await desktop.getByRole("button", { name: /SQL 合并 1/ }).click();
  await desktop.getByText(cachedSql, { exact: true }).waitFor();
  await desktop.getByRole("button", { name: /长 SQL 0/ }).click();
  await desktop.getByRole("button", { name: /查看已完成 SQL/ }).click();
  await desktop.getByText("4.25", { exact: true }).waitFor();
  if (process.env.MONITOR_DIAG_SCREENSHOT) await desktop.screenshot({ path: process.env.MONITOR_DIAG_SCREENSHOT, fullPage: true });
  await desktop.getByLabel("诊断问题").fill("请检查这组短查询");
  await desktop.locator(".copilot").getByRole("button", { name: "带 Markdown 到聊天" }).click();
  await desktop.waitForURL("**/chat?*performance_report=*");
  assert.equal(reportRequests.length, 1);
  assert.equal(reportRequests.pop().targetId, "one");
  assert.ok(!desktop.url().includes("short_fixture"));
  const draft = desktop.locator('[contenteditable="true"]').filter({ visible: true }).first();
  await draft.waitFor();
  await desktop.waitForFunction(() => Array.from(document.querySelectorAll('[contenteditable="true"]')).some(editor => editor.textContent?.includes("SELECT short_fixture")));
  assert.match(await draft.innerText(), /请检查这组短查询/);
  assert.match(await draft.innerText(), /已完成 SQL/);
  assert.deepEqual(sent, []);
  await desktop.goto(origin + "/performance-monitor?view=diagnostics");
  longReport = true;
  await desktop.getByLabel("诊断问题").fill("长报告问题");
  await desktop.locator(".workbench .panel-head").getByRole("button", { name: "带 Markdown 到聊天" }).click();
  await desktop.waitForURL("**/chat?*performance_report=*");
  await desktop.getByText("diagnostics-fixture.md", { exact: true }).first().waitFor();
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].includes(cacheReport.repeat(3000)));
  assert.equal(reportRequests.pop().targetId, "one");
  assert.match(await draft.innerText(), /长报告问题/);
  assert.doesNotMatch(await draft.innerText(), /SELECT short_fixture/);
  assert.deepEqual(sent, []);
  longReport = false;
  await desktop.goto(origin + "/performance-monitor?view=diagnostics");
  const fileInput = desktop.locator('input[type="file"][accept=".sql,.txt,.md,.markdown"]');
  await fileInput.setInputFiles({ name: "fixture.sql", mimeType: "text/plain", buffer: Buffer.from(sql) });
  const preview = desktop.getByRole("dialog", { name: "准备 SQL 分析材料" });
  await preview.waitFor();
  assert.match(await preview.getByLabel("Markdown 原文").inputValue(), /    SELECT fixture_value/);
  const downloadEvent = desktop.waitForEvent("download");
  await preview.getByRole("button", { name: "下载 Markdown" }).click();
  assert.match((await downloadEvent).suggestedFilename(), /fixture\.md$/);
  await preview.getByRole("button", { name: "带到新聊天" }).click();
  await desktop.waitForURL("**/chat?*performance_report=*");
  const composer = desktop.locator('[contenteditable="true"]').filter({ visible: true }).first();
  await composer.waitFor();
  await desktop.waitForFunction(() => Array.from(document.querySelectorAll('[contenteditable="true"]')).some(editor => editor.textContent?.includes("SELECT fixture_value")));
  assert.match(await composer.innerText(), /SELECT fixture_value/);
  assert.deepEqual(sent, []);

  await desktop.goto(origin + "/performance-monitor?view=diagnostics");
  await desktop.getByLabel("日志来源").selectOption("database/fixture");
  await desktop.getByRole("button", { name: "查询分析" }).click();
  await desktop.getByRole("button", { name: "预览 Markdown" }).first().click();
  await preview.waitFor();
  assert.equal(await preview.getByLabel("Markdown 原文").inputValue(), markdown);
  assert.equal(reportRequests.length, 1);
  assert.equal(reportRequests[0].source, "database/fixture");
  await preview.getByRole("button", { name: "关闭" }).click();

  await rail.getByRole("link", { name: "研发工作台", exact: true }).click();
  await desktop.waitForURL("**/work-canvas");
  const workbench = desktop.getByRole("navigation", { name: "研发工作台", exact: true });
  await workbench.getByRole("link", { name: "工作画布" }).waitFor();
  await workbench.getByRole("link", { name: "任务中心", exact: true }).click();
  await desktop.waitForURL("**/task-center");
  await workbench.getByRole("link", { name: "任务中心", exact: true }).and(workbench.locator('a[aria-current="page"]')).waitFor();
  await workbench.getByRole("link", { name: "知识中心", exact: true }).click();
  await desktop.waitForURL("**/knowledge");
  await workbench.getByRole("link", { name: "知识中心", exact: true }).and(workbench.locator('a[aria-current="page"]')).waitFor();
  assert.equal(await rail.getByRole("link", { name: "研发工作台", exact: true }).getAttribute("aria-current"), "page");
  assert.equal(await workbench.getByRole("link", { name: "任务中心" }).count(), 1);

  const mobile = await fixture({ width: 390, height: 844 }, "user");
  await mobile.goto(origin + "/performance-monitor");
  await mobile.getByRole("button", { name: "打开工作台菜单" }).click();
  const mobileMenu = await verifyMonitorPanel(mobile);
  assert.deepEqual(await mobileMenu.getByRole("region").evaluateAll(items => items.map(item => item.getAttribute("aria-label"))), ["实时观测", "回放与诊断"]);
  await mobileMenu.getByRole("link", { name: "历史回放" }).click();
  await mobile.getByRole("heading", { name: "历史回放" }).waitFor();
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
  await mobile.getByRole("button", { name: "打开工作台菜单" }).click();
  assert.equal(await mobileMenu.getByRole("link").count(), 8);
  await verifyMonitorPanel(mobile);
  const mobileRail = mobile.getByRole("navigation", { name: "工作台导航" });
  assert.equal(await mobileRail.getByRole("link", { name: /^(知识中心|任务中心)$/ }).count(), 0);
  await mobileRail.getByRole("link", { name: "研发工作台", exact: true }).click();
  await mobile.waitForURL("**/work-canvas");
  await mobile.getByRole("button", { name: "打开工作台菜单" }).click();
  const mobileWorkbench = mobile.getByRole("navigation", { name: "研发工作台", exact: true });
  await mobileWorkbench.getByRole("link", { name: "任务中心", exact: true }).waitFor();
  assert.equal(await mobileWorkbench.getByRole("link", { name: "知识中心", exact: true }).count(), 1);
  assert.deepEqual(errors, []);
  console.log("Project filtering, database discovery, multi-database edits, pause/resume, live SQL, workbench navigation, mobile menus, and Markdown handoff passed.");
} finally {
  await browser.close();
}
