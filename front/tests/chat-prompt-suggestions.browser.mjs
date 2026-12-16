// Synthetic API and WebSocket fixtures. No provider or real account is used.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const require = process.env.GOAL_TEST_TOOLS
  ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json"))
  : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, hasTouch: true });
page.setDefaultTimeout(8_000);
const sent = [];
const sampled = [];
const text = "看看 `WipService.Post` 是怎么校验重复报工的。";
let delayedSample;
let releaseSample;
let sampleResponse = { suggestion: text };
let locked = false;
await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
await page.route("**/api/**", async route => {
  const name = new URL(route.request().url()).pathname;
  let body = [];
  if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" },
    catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture",
      profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "cloud-fixture", name: "云端测试模型", model: "cloud-fixture" }] }] } } } };
  else if (name.endsWith("/settings/ui")) body = { theme: "light", language: "zh-CN" };
  else if (name.endsWith("/sessions/list")) body = { sessions: [] };
  else if (name.endsWith("/bots/library")) body = { templates: [], rooms: [] };
  else if (name.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (name.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "name" };
  else if (name.endsWith("/agent-providers/environments")) body = [
    { id: "codex", name: "Codex", installed: true, chat_supported: true },
    { id: "deepseek-harness", name: "DeepSeek Harness", installed: true, chat_supported: true },
  ];
  else if (name.endsWith("/codex-model-policy")) body = {
    models: [
      { id: "fixture", name: "GPT-5.6 Terra", profile_name: null, is_builtin: true, image_input: "none", supports_reasoning_effort: true, reasoning_efforts: ["medium", "high"] },
      { id: "fixture-sol", name: "GPT-6.2 Sol", profile_name: null, is_builtin: true, image_input: "none", supports_reasoning_effort: true, reasoning_efforts: ["medium", "high"] },
    ],
    allowed_model_ids: ["fixture", "fixture-sol"], default_model_id: "fixture", allow_chat_model_override: !locked,
    allowed_reasoning_efforts: ["medium", "high"], default_reasoning_effort: "medium", allow_chat_reasoning_effort_override: !locked, profile_models: [],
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
    if (sampleResponse === null) return route.fulfill({ status: 503, body: "" });
    await route.fulfill({ json: sampleResponse }).catch(() => {}); // A draft can abort the response.
    return;
  } else if (/\/sessions\/[^/]+$/.test(name)) body = { id: name.split("/").at(-1), project_id: 11, title: "Fixture",
    messages: sent.at(-1)?.message === "test" ? [
      { id: sent.length - 1, role: "user", content: "test", created_at: new Date().toISOString() },
      { id: sent.length, role: "assistant", content: "收到，测试正常。", created_at: new Date().toISOString() },
    ] : [],
    preferences: { agent: "codex", codex_model_id: "fixture" } };
  await route.fulfill({ json: body });
});
await page.routeWebSocket("**/api/v1/chat/ws*", socket => socket.onMessage(data => {
  const request = JSON.parse(String(data));
  if (!request.message) return;
  const id = sent.push(request);
  socket.send(JSON.stringify({ type: "delivery_started" }));
  socket.send(JSON.stringify({ type: "session_ready" }));
  socket.send(JSON.stringify({ type: "content", content: request.message === "test" ? "收到，测试正常。" : `回复 ${id}` }));
  socket.send(JSON.stringify({ type: "completed", metadata: { assistant_message_id: id, prompt_suggestion_available: request.message !== "缺少预测标记" } }));
}));

const base = process.env.CHAT_TEST_URL ?? "http://127.0.0.1:3796/chat";
const editor = page.getByRole("textbox", { name: "聊天输入，输入斜杠可引用项目" });
const accept = page.getByRole("button", { name: /^采用建议/ });
const picker = page.getByRole("button", { name: "选择模型和智能体" });
const panel = page.getByRole("dialog", { name: "模型和智能体" });
const artifacts = process.env.CHAT_TEST_ARTIFACTS;
if (artifacts) await mkdir(artifacts, { recursive: true });
async function send(message) {
  const number = sent.length + 1;
  await editor.fill(message);
  await editor.press("Enter");
  await page.getByText(message === "test" ? "收到，测试正常。" : `回复 ${number}`, { exact: true }).waitFor();
}

try {
  await page.goto(`${base}?session=fixture&project=11`, { timeout: 60_000 });
  await editor.waitFor({ timeout: 60_000 });
  await picker.filter({ hasText: "GPT-5.6 Terra" }).waitFor();
  await send("看看工序报工的逻辑");
  assert.equal(sent[0].agent, "codex");
  assert.equal(sent[0].prompt_suggestions, true, "a fresh browser requests a suggestion on the normal Codex path");
  await accept.waitFor();
  await page.getByRole("button", { name: "添加到聊天", exact: true }).click();
  const toggle = page.getByRole("menuitemcheckbox", { name: /^提示词预测/ });
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  await editor.click();
  await accept.waitFor({ timeout: 1500 });
  assert.deepEqual(sampled, [1], "checking the switch keeps the current suggestion without sampling again");
  await editor.press("Escape");
  assert.equal(await accept.count(), 0);
  await page.getByRole("button", { name: "添加到聊天", exact: true }).click();
  await toggle.click();
  await send("关闭时没有建议");
  assert.equal(sent[1].prompt_suggestions, undefined);
  await page.getByRole("button", { name: "添加到聊天", exact: true }).click();
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await toggle.click();
  await send("启用后预测下一句");
  await accept.waitFor();
  assert.equal(sent[2].prompt_suggestions, true);
  assert.equal(await editor.getAttribute("data-placeholder"), text);
  assert.equal(await editor.innerText(), "");
  await editor.press("Tab");
  assert.equal(await editor.innerText(), text);
  assert.equal(await accept.count(), 0);
  assert.equal(sent.length, 3);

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
  assert.equal(sent.length, 5);
  assert.deepEqual(sampled, [1, 3, 4, 5]);

  assert.equal(await picker.count(), 1, "mobile shows a single composer trigger");
  await picker.tap();
  const sheet = await panel.boundingBox();
  assert.ok(sheet && sheet.x === 0 && sheet.width === 390 && Math.abs(sheet.y + sheet.height - 844) < 2);
  assert.equal(await panel.getByRole("tab", { name: "Codex 本地" }).getAttribute("aria-selected"), "true");
  if (artifacts) await page.screenshot({ path: path.join(artifacts, "chat-model-picker-mobile.png") });
  assert.equal(await panel.getByRole("tab", { name: "DeepSeek Harness" }).count(), 0);
  assert.equal(await panel.getByRole("tab", { name: "CodeBuddy CLI" }).count(), 0);
  await panel.getByRole("tab", { name: "云端模型" }).tap();
  assert.match(await page.locator('[aria-label="选择模型和智能体"]:visible').innerText(), /GPT-5.6 Terra/, "browsing a provider does not change the active model");
  await panel.getByRole("button", { name: "关闭模型选择" }).tap();

  await page.setViewportSize({ width: 1440, height: 960 });
  assert.equal(await picker.count(), 1, "desktop shows a single composer trigger");
  await picker.click();
  await panel.getByRole("tab", { name: "云端模型" }).click();
  await panel.getByRole("button", { name: "云端测试模型", exact: true }).click();
  await page.keyboard.press("Escape");
  await send("使用云端模型");
  assert.equal(sent.at(-1).agent, undefined);
  assert.equal(sent.at(-1).model_id, "cloud-fixture");
  assert.equal(sent.at(-1).codex_fast_mode, undefined);

  await picker.click();
  await panel.getByRole("textbox", { name: "搜索模型和智能体" }).fill("Sol");
  await panel.getByRole("button", { name: /GPT-6.2 Sol/ }).click();
  const slider = panel.getByRole("slider", { name: "推理强度" });
  const track = await slider.boundingBox();
  assert.ok(track && track.width > 60);
  await page.mouse.move(track.x + 9, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width - 9, track.y + track.height / 2, { steps: 6 });
  await page.mouse.up();
  assert.equal(await slider.getAttribute("aria-valuetext"), "高");
  await slider.press("Home");
  assert.equal(await slider.getAttribute("aria-valuetext"), "中");
  await slider.press("End");
  const fast = panel.getByRole("button", { name: "Fast", exact: true });
  assert.equal(await fast.getAttribute("aria-pressed"), "false");
  await fast.click();
  assert.equal(await fast.getAttribute("aria-pressed"), "true");
  if (artifacts) await page.screenshot({ path: path.join(artifacts, "chat-model-picker-desktop.png") });
  await page.keyboard.press("Escape");
  await send("用另一模型继续分析");
  assert.equal(sent.at(-1).agent, "codex");
  assert.equal(sent.at(-1).codex_model_id, "fixture-sol");
  assert.equal(sent.at(-1).codex_reasoning_effort, "high");
  assert.equal(sent.at(-1).codex_fast_mode, true);
  await accept.waitFor();
  await editor.press("Escape");
  await picker.click();
  await fast.click();
  await page.keyboard.press("Escape");
  await send("切回标准速度");
  assert.equal(sent.at(-1).codex_fast_mode, false);
  await accept.waitFor();

  await page.goto(`${base}?new=prediction&project=11`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await picker.filter({ hasText: "GPT-5.6 Terra" }).waitFor({ timeout: 30_000 });
  delayedSample = new Promise(resolve => { releaseSample = resolve; });
  const pending = page.waitForRequest(request => request.url().endsWith("/prompt-suggestion"), { timeout: 6000 });
  sampleResponse = { suggestion: "帮我梳理一下当前项目的主要模块和启动入口。", source: "project_starter" };
  await send("test");
  assert.equal(new URL((await pending).url()).pathname, `/api/v1/chat/sessions/${sent.at(-1).session_id}/prompt-suggestion`);
  await page.getByText("正在预测下一句…", { exact: true }).waitFor();
  await page.getByRole("button", { name: "添加到聊天", exact: true }).click();
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  releaseSample();
  delayedSample = null;
  await accept.waitFor();
  assert.equal(await editor.getAttribute("data-placeholder"), sampleResponse.suggestion);
  assert.ok((await editor.evaluate(element => getComputedStyle(element, "::before").content)).includes(sampleResponse.suggestion));
  await page.getByText("项目建议", { exact: true }).waitFor();
  if (artifacts) await page.screenshot({ path: path.join(artifacts, "prompt-suggestion-menu.png") });
  await editor.click();
  await editor.press("ArrowRight");
  assert.equal(await editor.innerText(), sampleResponse.suggestion);
  assert.equal(sampled.filter(id => id === sent.length).length, 1);
  sampleResponse = { suggestion: null, source: "none" };
  await send("谢谢，结束了");
  await page.getByText("本轮暂无合适的建议", { exact: true }).waitFor();
  assert.equal(await accept.count(), 0);
  sampleResponse = { suggestion: null, source: "unavailable" };
  await send("预测服务不可用");
  await page.getByText("本轮提示词预测暂不可用", { exact: true }).waitFor();
  assert.equal(await accept.count(), 0);
  sampleResponse = null;
  await send("接口异常");
  await page.getByText("本轮提示词预测暂不可用", { exact: true }).waitFor();
  assert.equal(sampled.at(-1), sent.length);
  await send("缺少预测标记");
  await page.getByText("本轮提示词预测暂不可用", { exact: true }).waitFor();
  assert.ok(!sampled.includes(sent.length));

  const setHidden = hidden => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  sampleResponse = { suggestion: text, source: "codex" };
  await setHidden(true);
  await send("切回页面后继续");
  await page.getByText("正在预测下一句…", { exact: true }).waitFor();
  await page.waitForTimeout(350);
  assert.ok(!sampled.includes(sent.length));
  await setHidden(false);
  await accept.waitFor();
  await setHidden(true);
  await setHidden(false);
  assert.equal(await editor.getAttribute("data-placeholder"), text);
  assert.equal(sampled.filter(id => id === sent.length).length, 1);

  locked = true;
  await page.evaluate(() => window.dispatchEvent(new Event("aiagent:codex-policy-changed")));
  await picker.click();
  await panel.getByText("管理员已固定模型").waitFor();
  assert.equal(await panel.getByRole("button", { name: "GPT-6.2 Sol", exact: true }).isDisabled(), true);
  assert.equal(await slider.isDisabled(), true);
  assert.equal(await slider.getAttribute("aria-valuetext"), "中");
  console.log("Passed: chat prediction, desktop/mobile model selection, drag and keyboard reasoning controls, and Fast on/off request payloads.");
} finally {
  await browser.close();
}
