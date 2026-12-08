// Run against a local Next dev server. All API responses are synthetic.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const tools = process.env.CHAT_LIBRARY_TEST_TOOLS;
const require = tools ? createRequire(path.resolve(tools, "package.json")) : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHAT_LIBRARY_TEST_BROWSER });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
let uploads = 0;
let sent = 0;
let saved = null;
let png = null;
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
await page.route("**/api/**", async (route) => {
  const pathname = new URL(route.request().url()).pathname;
  let body = [];
  if (pathname.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture" };
  else if (pathname.endsWith("/settings/ui")) body = { theme: "light", language: "zh-CN" };
  else if (pathname.endsWith("/settings")) body = {
    ui: { language: "zh-CN" },
    catalog: { version: 1, services: Object.fromEntries(
      ["llm", "embedding", "search", "tts", "stt", "imagegen", "videogen"].map((service) => [service, { active_profile_id: null, profiles: [] }]),
    ) },
  };
  else if (pathname.endsWith("/sessions/list")) body = { sessions: [] };
  else if (pathname.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (pathname.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "recent" };
  else if (pathname.endsWith("/codex-model-policy")) body = { models: [], allowed_model_ids: [], allowed_reasoning_efforts: [], profile_models: [] };
  else if (pathname.endsWith("/image-ocr-policy")) body = { enabled: false, native_image_input_enabled: false };
  else if (pathname.endsWith("/chat/stream")) sent++;
  else if (pathname.endsWith("/uploads/mine")) body = saved ? [saved] : [];
  else if (pathname.endsWith("/attachments/drawings")) {
    uploads++;
    if (uploads === 1) return route.fulfill({ status: 400, json: { message: "模拟保存失败" } });
    const form = route.request().postDataBuffer();
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const start = form.indexOf(signature);
    const end = form.indexOf(Buffer.from("IEND"), start) + 8;
    assert.ok(start > 0 && end > start);
    png = form.subarray(start, end);
    saved = { id: "fixture-drawing", file_name: "绘图-测试.png", content_type: "image/png", size_bytes: png.length, kind: "image", created_at: new Date().toISOString() };
    body = saved;
  } else if (pathname.endsWith("/fixture-drawing/preview") || pathname.endsWith("/fixture-drawing/content")) {
    return route.fulfill({ status: 200, contentType: "image/png", body: png });
  }
  await route.fulfill({ json: body });
});
await page.routeWebSocket("**/api/v1/chat/ws*", (socket) => socket.onMessage(() => { sent++; }));

try {
  await page.goto(process.env.CHAT_DRAWING_TEST_URL ?? "http://127.0.0.1:3782/chat", { timeout: 120_000 });
  const editor = page.locator('[contenteditable="true"]:visible').first();
  await editor.fill("保留这段聊天草稿", { timeout: 120_000 });
  await page.getByRole("button", { name: "打开或关闭右侧面板", exact: true }).click();
  await page.getByRole("button", { name: "资料库", exact: true }).first().click();
  await page.getByRole("button", { name: "最近保存的图片", exact: true }).click();
  const open = async () => {
    await page.getByRole("button", { name: "添加到聊天", exact: true }).click();
    await page.getByRole("menuitem", { name: /^绘图/ }).click();
    return page.getByRole("dialog", { name: "绘图", exact: true });
  };
  const drawing = await open();
  const confirm = drawing.getByRole("button", { name: "确认并添加" });
  assert.equal(await confirm.isDisabled(), true);
  const canvas = drawing.getByLabel("绘图画布");
  const box = await canvas.boundingBox();
  assert.ok(box);
  async function draw(tool, x1, y1, x2, y2) {
    await drawing.getByRole("button", { name: tool, exact: true }).click();
    await page.mouse.move(box.x + x1, box.y + y1);
    await page.mouse.down();
    await page.mouse.move(box.x + x2, box.y + y2, { steps: 6 });
    await page.mouse.up();
  }
  await draw("矩形", 40, 40, 190, 130);
  await draw("箭头", 190, 80, 310, 80);
  await drawing.getByRole("button", { name: "撤销" }).click();
  await drawing.getByRole("button", { name: "重做" }).click();
  await drawing.getByRole("button", { name: "文字", exact: true }).click();
  await canvas.click({ position: { x: 60, y: 77 } });
  await drawing.getByRole("textbox", { name: "绘图文字" }).fill("架构组件");
  await drawing.getByRole("button", { name: "添加文字" }).click();
  await confirm.click();
  await drawing.getByRole("alert").filter({ hasText: "模拟保存失败" }).waitFor();
  await confirm.click();
  await drawing.waitFor({ state: "detached" });
  assert.equal(await editor.innerText(), "保留这段聊天草稿");
  const thumbnail = page.getByRole("button", { name: "放大 绘图-测试.png", exact: true }).getByRole("img");
  await thumbnail.waitFor();
  assert.ok(await thumbnail.evaluate((image) => image.decode().then(() => image.naturalWidth)));
  assert.equal(uploads, 2);
  assert.ok(png.readUInt32BE(16) > 300);

  await page.getByRole("heading", { name: "绘图-测试.png", exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭右侧面板", exact: true }).click();
  await page.getByRole("button", { name: "移除 绘图-测试.png", exact: true }).click();
  await thumbnail.waitFor({ state: "detached" });

  await page.setViewportSize({ width: 390, height: 830 });
  const mobileDrawing = await open();
  assert.ok((await mobileDrawing.boundingBox()).width <= 390);
  await page.keyboard.press("Escape");
  await mobileDrawing.waitFor({ state: "detached" });
  assert.equal(uploads, 2);
  assert.equal(sent, 0);
  assert.deepEqual(errors, []);
  console.log("PASS: desktop drawing, PNG retry, draft preservation, recent images before sending, mobile entry and Escape");
} finally {
  await browser.close();
}
