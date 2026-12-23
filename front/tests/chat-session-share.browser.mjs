// Browser coverage with synthetic account, session and share responses.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = process.env.GOAL_TEST_TOOLS
  ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json"))
  : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const base = process.env.CHAT_TEST_URL ?? "http://127.0.0.1:3796/chat";
const origin = new URL(base).origin;
const fixtureToken = "s".repeat(43);
const timestamp = "2026-12-10T09:00:00Z";
const firstAnswer = "## 工序报工逻辑\n\n先校验工序和数量，再写入报工记录。\n\n![外部内容](https://share-fixture.invalid/image.png)";
const thirdAnswer = ["| 字段 | 含义 |", "| --- | --- |", "| Qty | 报工数量 |", "", "```sql", "SELECT Qty FROM Report;", "```"].join("\n");
const answers = [{ id: 12, content: firstAnswer }, { id: 14, content: "不想公开的回答" }, { id: 16, content: thirdAnswer }];
const session = { id: "fixture", title: "报工流程梳理", project_id: 11, project_name: "测试项目", created_at: timestamp,
  updated_at: timestamp, message_count: 4, last_message: answers[1].content, sort_order: 1, priority: "normal", is_pinned: false };
const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 940 }, permissions: ["clipboard-read", "clipboard-write"] });
const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await ownerContext.newPage();
const guest = await guestContext.newPage();
const pageErrors = [];
const guestApiPaths = [];
let snapshot = null;
const link = { token: fixtureToken, created_at: timestamp, answer_count: 2 };
for (const tab of [page, guest]) tab.on("pageerror", error => pageErrors.push(error.message));
guest.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) guestApiPaths.push(new URL(request.url()).pathname); });

await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
await page.route("**/api/**", async route => {
  const name = new URL(route.request().url()).pathname;
  let body = [];
  if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" },
    catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture",
      profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "fixture", name: "Fixture", model: "fixture" }] }] } } } };
  else if (name.endsWith("/settings/ui")) body = { theme: "light", language: "zh-CN" };
  else if (name.endsWith("/sessions/list")) body = { sessions: [session] };
  else if (name.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (name.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "name" };
  else if (name.endsWith("/agent-providers/environments")) body = [{ id: "codex", name: "Codex", installed: true, chat_supported: true }];
  else if (name.endsWith("/codex-model-policy")) body = {
    models: [{ id: "fixture", name: "Fixture Codex", profile_name: null, is_builtin: true, image_input: "none", reasoning_efforts: [] }],
    allowed_model_ids: ["fixture"], default_model_id: "fixture", allow_chat_model_override: true, allowed_reasoning_efforts: [], profile_models: [],
  };
  else if (name.endsWith("/image-ocr-policy")) body = { enabled: false };
  else if (name.endsWith("/code-repositories/projects")) body = [{ id: 11, name: "fixture", display_name: "测试项目", repositories: [], repository_count: 0 }];
  else if (name.endsWith("/git/status")) body = { project_id: 11, repositories: [], state: "ready", message: "" };
  else if (name === "/api/v1/code-runtime/projects/11") body = { project_id: 11, profiles: [], runs: [] };
  else if (name === "/api/v1/sessions/fixture/share") {
    switch (route.request().method()) {
      case "POST":
        assert.deepEqual(route.request().postDataJSON(), { answer_ids: [12, 16], preview_revision: "fixture-revision" });
        snapshot = [firstAnswer, thirdAnswer];
        body = link;
        break;
      case "DELETE":
        snapshot = null;
        body = { revoked: true };
        break;
      default:
        body = snapshot ? { link, answers: [], preview_revision: null } : { link: null, answers, preview_revision: "fixture-revision" };
    }
  } else if (name === "/api/v1/sessions/fixture") body = { ...session, messages: [], preferences: {} };
  await route.fulfill({ json: body });
});
await guest.route("**/api/**", async route => {
  const name = new URL(route.request().url()).pathname;
  if (name === `/api/v1/session-shares/${fixtureToken}`) {
    assert.equal(route.request().headers().cookie, undefined);
    await route.fulfill(snapshot ? { json: { created_at: timestamp, answers: snapshot } }
      : { status: 404, json: { message: "分享链接已撤销。" } });
  } else if (name.endsWith("/settings/ui-language")) {
    await route.fulfill({ status: 401, json: {} });
  } else {
    await route.fulfill({ status: 401, json: { message: "请先登录。" } });
  }
});
await guest.route("https://share-fixture.invalid/**", route => { throw new Error(`Public answer loaded an external resource: ${route.request().url()}`); });

try {
  await page.goto(`${base}?session=fixture`);
  const sessionMenu = page.getByRole("button", { name: `会话菜单：${session.title}` });
  await sessionMenu.waitFor({ timeout: 60_000 });
  await sessionMenu.click();
  await page.getByRole("button", { name: "分享", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "分享会话回答" });
  await dialog.getByRole("checkbox", { name: "分享回答 2" }).uncheck();
  assert.equal(snapshot, null);
  await dialog.getByRole("button", { name: "创建分享链接" }).click();
  const expectedLink = `${origin}/chat-share/${fixtureToken}`;
  const linkInput = dialog.getByRole("textbox", { name: "分享链接" });
  await linkInput.waitFor();
  assert.equal(await linkInput.inputValue(), expectedLink);
  await dialog.getByRole("button", { name: "复制链接" }).click();
  await dialog.getByRole("button", { name: "已复制" }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expectedLink);
  const artifacts = process.env.CHAT_TEST_ARTIFACTS;
  if (artifacts) {
    await mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: path.join(artifacts, "session-share-desktop.png") });
  }

  const visitorPage = await guest.goto(expectedLink);
  assert.equal(visitorPage.headers()["referrer-policy"], "no-referrer");
  assert.match(visitorPage.headers()["x-robots-tag"], /noindex/);
  await guest.getByRole("heading", { name: "工序报工逻辑" }).waitFor();
  assert.equal(guest.url(), expectedLink);
  assert.ok(!guestApiPaths.some(path => path.endsWith("/auth/status")));
  assert.equal(await guest.locator("article img").count(), 0);
  assert.equal(await guest.getByText(answers[1].content, { exact: true }).count(), 0);

  const exportButton = guest.getByRole("button", { name: "导出 Markdown" });
  const download = async () => {
    const started = guest.waitForEvent("download");
    await exportButton.click();
    const file = await started;
    assert.equal(file.suggestedFilename(), "kunbuddy-shared-session-2026-12-10.md");
    const markdown = await readFile(await file.path(), "utf8");
    assert.equal(markdown, `# 坤伴会话分享\n\n## 回答 1\n\n${firstAnswer}\n\n## 回答 2\n\n${thirdAnswer}\n\n`);
  };
  const requestsBeforeExport = guestApiPaths.length;
  await download();
  if (artifacts) await guest.screenshot({ path: path.join(artifacts, "session-share-guest-mobile.png") });
  await guest.setViewportSize({ width: 1440, height: 900 });
  await download();
  const exportBounds = await exportButton.boundingBox();
  const titleBounds = await guest.getByRole("heading", { name: "坤伴会话分享" }).boundingBox();
  assert.ok(exportBounds.x > titleBounds.x && exportBounds.y <= titleBounds.y + titleBounds.height);
  assert.equal(guestApiPaths.length, requestsBeforeExport, "export uses the loaded guest snapshot");
  if (artifacts) await guest.screenshot({ path: path.join(artifacts, "session-share-guest-desktop.png") });
  await page.reload();
  await sessionMenu.click();
  await page.getByRole("button", { name: "分享", exact: true }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "分享链接" }).inputValue(), expectedLink);
  await dialog.getByRole("button", { name: "撤销分享" }).click();
  await dialog.getByText("已撤销分享，旧链接已失效。").waitFor();
  await guest.reload();
  await guest.getByText("分享链接无效或已撤销。", { exact: true }).waitFor();
  assert.equal(await exportButton.count(), 0);

  await dialog.getByRole("button", { name: "关闭分享" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "打开工作台抽屉" }).click();
  await sessionMenu.click();
  await page.getByRole("button", { name: "分享", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "分享回答 1" }).waitFor();
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x >= 8 && bounds.x + bounds.width <= 382);
  const choice = await dialog.getByRole("checkbox", { name: "分享回答 1" }).evaluate(el => el.parentElement.getBoundingClientRect().right);
  assert.ok(choice < bounds.x + bounds.width);
  if (artifacts) await page.screenshot({ path: path.join(artifacts, "session-share-owner-mobile.png") });
  assert.deepEqual(pageErrors, []);
  console.log("Session sharing passed: preview, clipboard, anonymous viewing, desktop and mobile Markdown downloads, and revocation.");
} finally {
  await browser.close();
}
