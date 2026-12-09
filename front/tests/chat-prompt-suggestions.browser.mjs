// Synthetic API and WebSocket fixtures. No provider or real account is used.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const require = process.env.GOAL_TEST_TOOLS
  ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json"))
  : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const sent = [];
const sampled = [];
const text = "请补充这一段的具体示例。";
let delayedSample;
let releaseSample;
await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
await page.route("**/api/**", async route => {
  const name = new URL(route.request().url()).pathname;
  let body = [];
  if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" },
    catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture",
      profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "fixture", name: "Fixture", model: "fixture" }] }] } } } };
  else if (name.endsWith("/settings/ui")) body = { theme: "light", language: "zh-CN" };
  else if (name.endsWith("/sessions/list")) body = { sessions: [] };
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
  else if (name.endsWith("/prompt-suggestion")) {
    assert.equal(route.request().method(), "POST");
    const request = route.request().postDataJSON();
    assert.deepEqual(Object.keys(request), ["assistant_message_id"]);
    sampled.push(request.assistant_message_id);
    if (delayedSample) await delayedSample;
    await route.fulfill({ json: { suggestion: text } }).catch(() => {}); // A draft can abort the response.
    return;
  } else if (/\/sessions\/[^/]+$/.test(name)) body = { id: name.split("/").at(-1), project_id: 11, title: "Fixture", messages: [],
    preferences: { agent: "codex", codex_model_id: "fixture" } };
  await route.fulfill({ json: body });
});
await page.routeWebSocket("**/api/v1/chat/ws*", socket => socket.onMessage(data => {
  const request = JSON.parse(String(data));
  if (!request.message) return;
  const id = sent.push(request);
  socket.send(JSON.stringify({ type: "content", content: `回复 ${id}` }));
  socket.send(JSON.stringify({ type: "completed", metadata: { assistant_message_id: id, prompt_suggestion_available: true } }));
}));

const base = process.env.CHAT_TEST_URL ?? "http://127.0.0.1:3796/chat";
const editor = page.getByRole("textbox", { name: "聊天输入，输入斜杠可引用项目" });
const accept = page.getByRole("button", { name: /^采用建议/ });
async function send(message) {
  const number = sent.length + 1;
  await editor.fill(message);
  await editor.press("Enter");
  await page.getByText(`回复 ${number}`, { exact: true }).waitFor();
}

try {
  await page.goto(`${base}?session=fixture&project=11`);
  await editor.waitFor({ timeout: 60_000 });
  await editor.evaluate(() => document.fonts.ready);
  await send("关闭时没有建议");
  assert.equal(sent[0].prompt_suggestions, undefined);
  await page.getByRole("button", { name: "添加到聊天", exact: true }).click();
  const toggle = page.getByRole("menuitemcheckbox", { name: /^提示词预测/ });
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await toggle.click();
  await send("启用后预测下一句");
  await accept.waitFor();
  assert.equal(sent[1].prompt_suggestions, true);
  assert.equal(await editor.getAttribute("data-placeholder"), text);
  assert.equal(await editor.innerText(), "");
  await editor.press("Tab");
  assert.equal(await editor.innerText(), text);
  assert.equal(await accept.count(), 0);
  assert.equal(sent.length, 2);

  delayedSample = new Promise(resolve => { releaseSample = resolve; });
  const thirdSample = page.waitForRequest(request => request.url().endsWith("/prompt-suggestion"));
  await send("手打内容优先");
  await thirdSample;
  await editor.fill("我的草稿");
  releaseSample();
  delayedSample = null;
  assert.equal(await editor.innerText(), "我的草稿");
  assert.equal(await accept.count(), 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await send("手机点按");
  await accept.click();
  assert.equal(await editor.innerText(), text);
  assert.equal(sent.length, 4);
  assert.deepEqual(sampled, [2, 3, 4]);
  console.log("Prompt suggestions passed: opt-in, desktop Tab, draft race, mobile tap, no automatic send.");
} finally {
  await browser.close();
}
