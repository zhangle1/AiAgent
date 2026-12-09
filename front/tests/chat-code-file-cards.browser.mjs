import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const tools = process.env.CHAT_TEST_TOOLS;
const require = tools ? createRequire(path.resolve(tools, "package.json")) : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ executablePath: process.env.CHAT_TEST_BROWSER_EXECUTABLE });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const resolved = [];
const slowPath = `D:/workspace/fixture-api/src/${"VeryLongDirectoryName".repeat(7)}/StorageInfoBarCodePreviewRequest.cs`;
const fastPath = "D:/workspace/fixture-web/src/pages/BatchPrintModal.tsx";
const code = "    const path = 'src/ShouldStayLiteral.cs';\n\n    console.log(path);";
const markdown = `构建通过，可以核对下面的文件。\n\n## Involved files\n\n- ${slowPath}\n- [批次打印](file:///${fastPath}#L3-L5)\n- \`repo/src/StorageInfoService.cs:2\`\n- repo/src/Unavailable.cs\n\n行内引用仍可查看：[服务](repo/src/StorageInfoService.cs#L2)。\n\n[外部链接](https://example.test/src/Example.cs)\n\n~~~text\n${code}\n~~~`;
const fileContents = ["export function printBatch() {", "    const label = '批次';", "    return label;", "}"].join("\n");
let releaseSlow;
const slowResolution = new Promise(resolve => { releaseSlow = resolve; });
page.on("pageerror", error => errors.push(error.message));
await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));

await page.route("**/api/**", async route => {
  const url = new URL(route.request().url());
  const name = url.pathname;
  let body = [];
  if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name.endsWith("/settings/ui")) body = { theme: "light", language: "zh-CN" };
  else if (name.endsWith("/settings")) body = {
    ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" },
    catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture", profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "fixture", name: "Fixture", model: "fixture" }] }] } } },
  };
  else if (name.endsWith("/sessions/list")) body = { sessions: [] };
  else if (name.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (name.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "name" };
  else if (name.endsWith("/sessions/fixture-session")) body = { id: "fixture-session", title: "代码引用", project_id: 7, preferences: {}, messages: [{ id: 1, role: "assistant", content: markdown, created_at: "2026-12-09T00:00:00Z" }] };
  else if (name.endsWith("/codex-model-policy")) body = { models: [], allowed_model_ids: [], default_model_id: "", allow_chat_model_override: true, allowed_reasoning_efforts: [], default_reasoning_effort: "", profile_models: [] };
  else if (name.endsWith("/image-ocr-policy")) body = { enabled: false, native_image_input_enabled: true };
  else if (name === "/api/v1/code-repositories/projects") body = [{ id: 7, name: "fixture", display_name: "测试项目", root_path: "fixture", repositories: [], repository_count: 0 }];
  else if (name.endsWith("/git/status")) body = { project_id: 7, repositories: [], state: "ready", message: "" };
  else if (name === "/api/v1/code-runtime/projects/7") body = { project_id: 7, profiles: [], runs: [] };
  else if (name.endsWith("/projects/7/resolve-file-reference")) {
    const { reference } = route.request().postDataJSON();
    resolved.push(reference);
    if (reference === slowPath) await slowResolution;
    if (reference.endsWith("Unavailable.cs")) return route.fulfill({ status: 404, json: { message: "Fixture file unavailable" } });
    const file = reference.match(/([^/]+?)(?::(\d+))?$/);
    body = { repository_name: "fixture", file_path: `src/${file[1]}`, line: file[2] ? Number(file[2]) : undefined };
  } else if (name === "/api/v1/code-repositories/fixture/file") {
    body = { path: url.searchParams.get("path"), content: fileContents, line_count: 4 };
  }
  await route.fulfill({ json: body });
});

try {
  const baseUrl = process.env.CHAT_TEST_URL ?? "http://127.0.0.1:3796/chat";
  await page.goto(`${baseUrl}?session=fixture-session&project=7`);
  const cards = page.locator("[data-code-file-card]");
  const grouped = page.locator("[data-code-reference-list]");
  const fast = page.getByRole("button", { name: "在右侧打开 BatchPrintModal.tsx，第 3 行", exact: true });
  await fast.waitFor();
  assert.equal(await grouped.count(), 1);
  assert.equal(await cards.count(), 3);
  await grouped.getByText("涉及 4 个文件", { exact: true }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Involved files" }).evaluate(heading => getComputedStyle(heading).position), "absolute");
  assert.equal(await fast.getAttribute("title"), `${fastPath}:3`);
  assert.equal(await page.getByRole("link", { name: "外部链接" }).getAttribute("href"), "https://example.test/src/Example.cs");
  assert.equal(await page.locator("article pre code").textContent(), `${code}\n`);
  assert.deepEqual(resolved, [], "Parsing history must not resolve files before a click");

  const assertNoChatOverflow = async () => assert.ok(await cards.first().evaluate(card => {
    const scroll = card.closest(".workspace-scroll");
    return scroll && scroll.scrollWidth <= scroll.clientWidth + 1;
  }));
  await assertNoChatOverflow();
  const artifacts = process.env.CHAT_TEST_ARTIFACTS;
  if (artifacts) {
    await mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: path.join(artifacts, "chat-code-file-cards.png") });
    await grouped.screenshot({ path: path.join(artifacts, "chat-code-file-list.png") });
  }

  const expand = grouped.getByRole("button", { name: "再显示 1 个文件", exact: true });
  const collapse = grouped.getByRole("button", { name: "收起文件", exact: true });
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  await expand.click();
  assert.equal(await cards.count(), 4);
  assert.equal(await collapse.getAttribute("aria-expanded"), "true");
  await collapse.click();
  assert.equal(await cards.count(), 3);
  await expand.click();

  await cards.filter({ hasText: "StorageInfoBarCodePreviewRequest.cs" }).getByRole("button").click();
  await fast.focus();
  await page.keyboard.press("Enter");
  const closePanel = page.getByRole("button", { name: "关闭右侧面板", exact: true });
  const panel = closePanel.locator("xpath=ancestor::aside[1]");
  await panel.getByText("src/BatchPrintModal.tsx", { exact: true }).waitFor();
  assert.equal(await cards.count(), 4, "Opening the panel must preserve list expansion");
  const line = panel.locator('[data-code-line="3"]');
  await line.waitFor();
  assert.equal(await line.locator("code").textContent(), "    return label;");
  assert.match(await line.getAttribute("class"), /bg-amber/);
  const slowReply = page.waitForResponse(response => response.url().endsWith("/resolve-file-reference") && response.request().postDataJSON().reference === slowPath);
  releaseSlow();
  await slowReply;
  await page.waitForFunction(() => document.querySelector('[data-code-file-card="StorageInfoBarCodePreviewRequest.cs"] button')?.getAttribute("aria-busy") === "false");
  await panel.getByText("src/BatchPrintModal.tsx", { exact: true }).waitFor();
  if (artifacts) await page.screenshot({ path: path.join(artifacts, "chat-code-file-preview.png") });

  const unavailable = cards.filter({ hasText: "Unavailable.cs" });
  await unavailable.getByRole("button").click();
  await unavailable.getByRole("alert").waitFor();
  await panel.getByText("src/BatchPrintModal.tsx", { exact: true }).waitFor();
  await closePanel.click();

  await page.setViewportSize({ width: 390, height: 844 });
  await collapse.click();
  await assertNoChatOverflow();
  if (artifacts) await page.screenshot({ path: path.join(artifacts, "chat-code-file-cards-mobile.png") });
  await fast.click();
  await line.waitFor();
  assert.equal(await line.locator("code").textContent(), "    return label;");
  assert.deepEqual(errors, []);
  console.log("PASS: responsive file cards, click and keyboard preview, exact code text, line highlight, stale selection and unavailable reference.");
} finally {
  releaseSlow();
  await browser.close();
}
