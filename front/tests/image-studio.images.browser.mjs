// Local UI, isolated project, real independent image files. No requests to a paid image provider.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
const require = createRequire(
  process.env.AIAGENT_BROWSER_TOOLS ? path.resolve(process.env.AIAGENT_BROWSER_TOOLS, "package.json") : import.meta.url,
);
const { chromium } = require("playwright");
const base = process.env.STUDIO_TEST_URL || "http://127.0.0.1:3782";
assert.match(base, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
const output = process.env.STUDIO_POSTER_OUTPUT;
if (output) fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-accelerated-2d-canvas"] });
const page = await browser.newPage({ viewport: { width: 1560, height: 1100 }, acceptDownloads: true });
const q = selector => page.locator(selector);
const button = name => page.getByRole("button", { name, exact: true }).first().click();
const control = name => page.getByLabel(name, { exact: true }).first();
const screen = async name => { if (output) await page.screenshot({ path: path.join(output, name + ".png") }); };
const input = name => fs.readFileSync(new URL("../public/image-studio/expo/" + name + ".png", import.meta.url));
const errors = [], requests = [];
const redraw = process.env.STUDIO_CLI_IMAGE ? fs.readFileSync(process.env.STUDIO_CLI_IMAGE) : input("ribbon");
let deferred;
const plans = [];
const steps = [
  ["背景", "云海和远山铺满画面，统一冷色光线", 0, 0, 100, 100, "sky"],
  ["主体", "独立的玻璃数字与浮岛城市", 2, 29, 96, 67, "island"],
  ["前景", "标题排版层，放在浮岛上方", 10, 7, 80, 19, "title"],
];
const complex = [
  steps[0], ["数字织锦", "从右上向左下盘旋，衔接云海与城市", 0, 23, 100, 72, "ribbon"],
  steps[1], ["飞机", "独立飞机向左飞行，放在右下角", 73, 74, 25, 10, "air"],
  ["艺术标题", "标题位于天空留白区域，便于单独调整", 11, 9, 78, 18, "title"],
  ["品牌标识", "两个标识沿页面顶部对齐", 5, 0, 90, 11, "logos"],
];
const getPlan = rows => ({
  intent: "generate", summary: "按画面中的独立对象拆分，保留可移动元素，文字在上方留白处排版。",
  style: "蓝白色玻璃材质、清晨逆光，统一透视。",
  layers: rows.map(([name, purpose, x, y, w, h], index) => ({name, purpose, x, y, w, h, prompt: purpose, transparent: index !== 0})),
});
const maple = process.env.STUDIO_MAPLE_PLAN ? JSON.parse(fs.readFileSync(process.env.STUDIO_MAPLE_PLAN, "utf8")).at(-1)
  : { ...getPlan([["红枫叶贴纸","透明单叶",8,8,84,84]]), layers: [{...getPlan(steps).layers[1], name:"红枫叶贴纸"}] };
let exercise = "", activeLayer = 0;
let gate;
page.on("pageerror", error => errors.push(error.message));
page.setDefaultTimeout(16000);
const inspect = async format => {
  await q('[title="导出"]').click();
  const wait = page.waitForEvent("download", { timeout: 60000 });
  await q("dialog button").filter({ hasText: format }).first().click();
  return await wait;
};
const exported = async () => JSON.parse(fs.readFileSync(await (await inspect("KBDESIGN.JSON")).path(), "utf8"));
async function pixels() {
  return await q(".is-board canvas").first().evaluate(async board => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const ctx = board.getContext("2d");
    const data = ctx.getImageData(0, 0, board.width, board.height).data;
    const hash = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hash)).join(".");
  });
}
try {
  await page.routeWebSocket(/\/api\//, () => {});
  await page.route("**/api/**", async route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.split("/api/v1/")[1] || "";
    if (key === "image-studio/generate" && new URL(req.url()).searchParams.get("project") === "1") {
      const data = req.postDataJSON();
      assert.equal(data.provider, "codex");
      if (new URL(req.url()).searchParams.get("operation") === "plan") {
        assert(data.plan);
        plans.push(data);
        activeLayer = 0;
        const plan = exercise === "maple" ? maple : getPlan(exercise === "complex" ? complex : steps);
        return route.fulfill({ json: plan });
      }
      requests.push(data);
      if (exercise === "complex") {
        const entry = complex[activeLayer++];
        if (activeLayer === 4) await gate.promise;
        return route.fulfill({contentType:"image/png", body:input(entry[6])});
      }
      if (exercise === "maple")
        return route.fulfill({ contentType:"image/png", body: process.env.STUDIO_MAPLE_PNG ? fs.readFileSync(process.env.STUDIO_MAPLE_PNG) : input("air") });
      if (data.prompt.includes("机尾改为青蓝色")) return route.fulfill({ contentType: "image/png", body: redraw });
      if (deferred) {
        const hold = deferred;
        hold.started();
        await hold.paused;
        await route.fulfill({ contentType: "image/png", body: input("sky") }).catch(() => {});
        hold.finished();
        return;
      }
      const asset = ["sky", "island", "title", "ribbon", "sky", null, "sky", "island", "air", "title"][requests.length - 1];
      if (!asset) return route.fulfill({ status: 400, json: {message: "服务不可用"} });
      return route.fulfill({ contentType: "image/png", body: input(asset) });
    }
    const replies = {
      "auth/status": { authenticated: true, role: "admin", username: "studio", user_id: "preview", is_admin: true },
      "code-repositories/projects": [{ id: 1, name: "demo", display_name: "海报设计", repositories: [] }],
      "sessions/list": { sessions: [] },
      "sessions/project-preferences": { preferences: [] },
      "agent-providers/environments": [],
      "agent-providers/codex-model-policy": { models: [
        { id: "builtin", name: "Codex 内置", is_builtin: true, image_input: "native" },
        { id: "profile", name: "其他 Profile", is_builtin: false }
      ], default_model_id: "builtin", allowed_model_ids: ["builtin", "profile"], allow_chat_model_override: true },
      "knowledge/list": [], "chat/skills": [],
    };
    return route.fulfill({ json: replies[key] || {} });
  });
  await page.goto(base + "/image-studio", { waitUntil: "domcontentloaded", timeout: 90000 });
  await q(".is-board canvas").first().waitFor({ timeout: 45000 });
  await button("AI 生图");
  await button("打开分层海报");
  await q(".is-layer:has-text('智算浮岛')").waitFor({timeout: 30000});
  await q('[title="只看图片图层"]').click();
  await q(".is-layer").last().scrollIntoViewIfNeeded();
  const docFile = await inspect("KBDESIGN.JSON");
  const doc = JSON.parse(fs.readFileSync(await docFile.path(), "utf8"));
  const photos = doc.layers.filter(l => l.kind === "image");
  assert.deepEqual([doc.width, doc.height, photos.length, doc.layers.filter(l => l.kind === "text").length], [1080,1920,6,5]);
  assert.equal(new Set(photos.map(l => l.src)).size, 6);
  assert.equal(await q(".is-layer img").count(), 6);
  const reference = fs.readFileSync(await (await inspect("PNG")).path());
  if (output) {
    await docFile.saveAs(path.join(output, "expo.kbdesign.json"));
    fs.writeFileSync(path.join(output, "expo.png"), reference);
    const psd = await inspect("PSD");
    await psd.saveAs(path.join(output, "expo.psd"));
    assert.equal(fs.readFileSync(await psd.path()).subarray(0,4).toString(), "8BPS");
  }
  await page.mouse.move(25, 65);
  await screen("layers");
  const original = await pixels(), states = new Set([original]);
  for (const photo of photos) {
    const row = q(".is-layer").filter({ hasText: photo.name });
    await row.click();
    const toggle = row.locator('[title="切换可见性"]');
    await toggle.click();
    const hidden = await pixels();
    assert(!states.has(hidden), photo.name + " must independently affect the canvas");
    states.add(hidden);
    if (photo.name.includes("浮岛")) await screen("without-island");
    await toggle.click();
    assert.equal(await pixels(), original);
    await control("X").fill(String(photo.x + 40));
    assert.notEqual(await pixels(), original);
    await q('[title="撤销"]').click();
    assert.equal(await pixels(), original);
    console.log(photo.name, "PNG", createHash("sha256").update(Buffer.from(photo.src.split(",")[1],"base64")).digest("hex").slice(0,12), "hide / move / undo OK");
  }
  await q('input[type=file][accept*="kbdesign"]').setInputFiles({
    name: "重开.kbdesign.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await q(".is-tabs .active:has-text('重开')").waitFor();
  assert.equal(await pixels(), original);
  await q('[title="选择项目与设计位置"]').click();
  await button("进入项目会话");
  await button("新建画布");
  await q("dialog:modal input").first().fill("聊天生图");
  await button("创建");
  await button("聊天");
  await control("设计要求").fill("参考这张图绘制云海城市，保留标题「智算夯基 时代之擎」");
  await q('label[title="附图片"] input').setInputFiles({name:"参考.png",mimeType:"image/png",buffer:reference});
  assert.equal(await control("聊天创作模式").inputValue(), "layers");
  const before = await pixels();
  await button("发送并生图");
  await q(".is-offer .is-gen-grid figure").nth(2).waitFor();
  assert.notEqual(await pixels(), before);
  assert.equal(await q(".is-layer img").count(), 0);
  assert.equal(await q(".is-conversation").isVisible(), true);
  assert.match(requests[2].prompt, /排版层/);
  assert.deepEqual(requests.map(r => r.transparent), [false, true, true]);
  assert(requests.every(r => r.reference === "data:image/png;base64," + reference.toString("base64")));
  assert.equal(new Set(requests.map(r => r.prompt)).size, 3);
  await screen("generated-preview");
  const previewPixels = await pixels();
  await q("footer:has-text('草稿已保存'):has-text('AI 提案待确认')").waitFor();
  await page.reload();
  await q(".is-offer .is-gen-grid figure").nth(2).waitFor({ timeout: 30000 });
  assert.equal(requests.length, 3);
  assert.equal(await pixels(), previewPixels);
  await q('[title="保存草稿"]').click();
  await q("footer:has-text('草稿已保存')").waitFor();
  await q(".is-switch").getByRole("button", { name: "编辑", exact: true }).click();
  await q(".is-layer:has-text('前景 · AI')").waitFor();
  const generated = await exported();
  assert.equal(generated.layers.length, 3);
  assert(generated.layers[2].y + generated.layers[2].h < generated.layers[1].y);
  assert.equal(new Set(generated.layers.map(l => l.src)).size, 3);
  await q(".is-layer:has-text('前景 · AI')").click();
  await control("X").fill("44");
  await button("AI 生图");
  await control("生图模式").selectOption("cutout");
  await control("生图提示词").fill("蓝色飘带");
  await button("生成预览");
  await button("替换选中图片 · 前景 · AI");
  const changed = await exported();
  assert.deepEqual(changed.layers.slice(0,2), generated.layers.slice(0,2));
  assert.equal(changed.layers[2].x, 44);
  assert.equal(changed.layers[2].id, generated.layers[2].id);
  assert.equal(changed.layers[2].src, "data:image/png;base64," + input("ribbon").toString("base64"));
  const after = await pixels();
  await q('[title="撤销"]').click();
  assert.notEqual(await pixels(), after);
  await q('[title="重做"]').click();
  assert.equal(await pixels(), after);
  await q('[title="保存草稿"]').click();
  await q("footer:has-text('草稿已保存')").waitFor();
  await page.reload();
  await q(".is-layer:has-text('前景 · AI')").waitFor({timeout:30000});
  assert.deepEqual(await exported(), changed);
  assert.equal(await pixels(), after);
  await button("AI 生图");
  await control("生图模式").selectOption("cutout");
  await control("生图提示词").fill("应当透明");
  await button("生成预览");
  await q('[role=alert]:has-text("缺少透明背景")').waitFor();
  assert.equal(await pixels(), after);
  await button("生成预览");
  await q('[role=alert]:has-text("服务不可用")').waitFor();
  assert.equal(await pixels(), after);
  await q(".is-switch").getByRole("button", { name: "编辑", exact: true }).click();
  await control("文字").click();
  await q(".is-board").click();
  await control("文字内容").fill("保留人工标题");
  const manual = await exported();
  await button("AI 生图");
  await control("生图模式").selectOption("layers");
  await button("生成预览");
  await button("查看合成效果");
  await q("dialog:modal canvas").waitFor();
  await button("关闭预览");
  await button("加入当前画布 · 3 层");
  const combined = await exported();
  assert.equal(combined.layers.length, manual.layers.length + 3);
  assert.deepEqual(combined.layers.at(-1), manual.layers.at(-1));
  assert.equal(combined.layers.at(-1).text, "保留人工标题");
  await q('[title="撤销"]').click();
  assert.deepEqual(await exported(), manual);
  await button("聊天");
  await button("用当前画布继续生图");
  assert.equal(await control("附预览图").isChecked(), true);
  await control("聊天创作模式").selectOption("single");
  await control("设计要求").fill("生成一张标题图片，标题为「连接未来」");
  await button("发送并生图");
  await q(".is-offer .is-gen-grid figure").waitFor();
  assert(requests.at(-1).reference.startsWith("data:image/png;base64,"));
  const download = page.waitForEvent("download");
  await button("保存并下载 PNG");
  const bytes = fs.readFileSync(await (await download).path());
  assert.equal(bytes.subarray(1,4).toString(), "PNG");
  await q("footer:has-text('草稿已保存')").waitFor();
  await page.reload();
  await q(".is-msg:has-text('生成一张标题图片')").waitFor({timeout: 30000});
  assert.equal(requests.length, 10);
  const withHeading = await exported();
  assert.equal(withHeading.layers.length, manual.layers.length + 2);
  assert.equal(withHeading.layers.at(-1).kind, "text");
  assert.equal(withHeading.layers.at(-1).text, "连接未来");
  assert(!requests.at(-1).prompt.includes("连接未来"));
  await q(".is-switch").getByRole("button", { name: "编辑", exact: true }).click();
  await control("文字内容").fill("人工改标题");
  assert.equal((await exported()).layers.at(-1).text, "人工改标题");
  await button("聊天");
  for (const switchFile of [false, true]) {
    const ready = Promise.withResolvers(), paused = Promise.withResolvers(), finished = Promise.withResolvers();
    deferred = { started: ready.resolve, paused: paused.promise, finished: finished.resolve };
    const count = requests.length;
    await control("聊天创作模式").selectOption("layers");
    await control("设计要求").fill("取消测试");
    await button("发送并生图");
    await Promise.race([ready.promise, page.waitForTimeout(7000).then(() => { throw Error("generation did not start"); })]);
    if (switchFile) await q(".is-tabs").getByText("智算夯基", { exact: false }).first().click();
    else await button("停止生图");
    paused.resolve();
    await finished.promise;
    deferred = undefined;
    await q(".is-conversation button:has-text('停止生图')").waitFor({state:"hidden"});
    await page.waitForTimeout(200);
    assert.equal(requests.length, count + 1);
    assert.equal(await q(".is-offer").count(), 0);
    if (switchFile) {
      assert.equal(await pixels(), original);
      await q(".is-tabs").getByText("聊天生图", { exact: false }).first().click();
      assert.equal(await q(".is-offer").count(), 0);
    }
  }
  await q(".is-tabs").getByText("智算夯基", { exact: false }).first().click();
  await q(".is-switch").getByRole("button", { name: "编辑", exact: true }).click();
  await q(".is-layer:has-text('前景 · 飞机')").click();
  await control("X").fill("703");
  await control("不透明度").fill("91");
  const beforeRedraw = await exported();
  const oldPlane = beforeRedraw.layers.find(l => l.name === "前景 · 飞机");
  await button("用 Codex 重绘此层");
  await page.waitForFunction(() => document.querySelector('select[aria-label="聊天创作模式"]')?.value === "redraw");
  await control("设计要求").fill("把机尾改为青蓝色，保持原来的构图");
  assert.equal(await q('a[href="/settings/models/image"]').count(), 0);
  assert.equal(await control("生图 Codex 模型").locator("option").count(), 1);
  await button("发送并生图");
  await q(".is-offer .is-gen-grid figure").waitFor();
  assert.equal(requests.at(-1).codexModelId, "builtin");
  assert.equal(requests.at(-1).reference, oldPlane.src);
  assert.equal(requests.at(-1).transparent, true);
  await screen("cli-preview");
  await q('[title="保存草稿"]').click();
  await q("footer:has-text('草稿已保存')").waitFor();
  const appliedPlane = await exported();
  const expected = structuredClone(beforeRedraw);
  expected.layers.find(l => l.id === oldPlane.id).src = "data:image/png;base64," + redraw.toString("base64");
  assert.deepEqual(appliedPlane, expected, "only the requested layer pixels may change");
  await q(".is-switch").getByRole("button", { name: "编辑", exact: true }).click();
  await control("X").fill("739");
  await q('[title="保存草稿"]').click();
  await q("footer:has-text('草稿已保存')").waitFor();
  await page.reload();
  await q(".is-layer:has-text('前景 · 飞机')").waitFor({ timeout: 30000 });
  expected.layers.find(l => l.id === oldPlane.id).x = 739;
  assert.deepEqual(await exported(), expected, "manual edit after redraw survives reload");
  const savedPixels = await pixels();
  await q('[title="撤销"]').click();
  assert.deepEqual(await exported(), appliedPlane, "undo manual move alone");
  await q('[title="撤销"]').click();
  assert.deepEqual(await exported(), beforeRedraw, "undo redraw alone");
  await q('[title="重做"]').click();
  await q('[title="重做"]').click();
  assert.equal(await pixels(), savedPixels);
  await q('[title="只看图片图层"]').click();
  await screen("cli-layers");
  if (output) {
    await (await inspect("KBDESIGN.JSON")).saveAs(path.join(output, "cli-edited.kbdesign.json"));
    await (await inspect("PNG")).saveAs(path.join(output, "cli-edited.png"));
  }
  console.log("Codex-only targeted redraw, alpha request, manual changes before/after, reload, two-step undo/redo OK");
  // No reference, no manual mode selection. The planner chooses the number and the geometry.
  await button("新建画布");
  await q("dialog:modal input").first().fill("纯文字智能创作");
  await button("创建");
  await button("聊天");
  assert.equal(await control("聊天创作模式").inputValue(), "auto");
  const initialCount = requests.length;
  exercise = "complex";
  gate = Promise.withResolvers();
  await control("设计要求").fill("画一张科技展海报，云海、织锦、城市、飞机、标题和标识都能单独移动");
  await button("发送要求");
  await q(".is-plan-step.running:has-text('飞机')").waitFor();
  assert.equal(await q(".is-plan-step img").count(), 3);
  assert.equal(await q(".is-plan-step").count(), 6);
  assert.equal(plans.at(-1).plan.mode, "auto");
  assert.equal(plans.at(-1).reference, undefined);
  const visibleStep = () => page.evaluate(() => {
    const bounds = document.querySelector(".is-messages").getBoundingClientRect();
    return [".is-plan header", ".is-plan-step.running"].every(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
    });
  });
  await page.waitForFunction(() => document.querySelector(".is-plan-step.running")?.getBoundingClientRect().bottom <= document.querySelector(".is-messages").getBoundingClientRect().bottom);
  assert(await visibleStep());
  await screen("smart-progress");
  gate.resolve();
  await q(".is-offer .is-gen-grid figure").nth(5).waitFor();
  assert.equal(requests.length - initialCount, 6);
  assert(requests.slice(initialCount).every(r => !r.reference));
  await q('[title="保存草稿"]').click();
  await q("footer:has-text('草稿已保存')").waitFor();
  const six = await exported();
  assert.deepEqual(six.layers.map(l => l.name), complex.map(row => row[0] + " · AI"));
  assert.equal(new Set(six.layers.map(l=>l.src)).size, 6);
  await page.reload();
  await q("details.is-plan summary").last().click();
  assert.equal(await q(".is-plan-step").count(), 6);
  assert.equal(requests.length - initialCount, 6);
  await screen("smart-summary");
  if (output) await (await inspect("KBDESIGN.JSON")).saveAs(path.join(output, "smart-six.kbdesign.json"));
  await button("新建画布");
  await q("dialog:modal input").first().fill("独立贴纸");
  await button("创建");
  await button("聊天");
  exercise = "maple";
  await control("设计要求").fill("只画一片透明背景的枫叶作为贴纸。");
  await button("发送要求");
  await q(".is-offer .is-gen-grid figure").waitFor();
  assert.equal(requests.length - initialCount, 7);
  assert.equal(requests.at(-1).transparent, true);
  assert.equal(requests.at(-1).reference, undefined);
  // Sending again with an unconfirmed proposal must still run the planner.
  const redo = "重新画一片红枫叶贴纸，透明背景。";
  await control("设计要求").fill(redo);
  page.once("dialog", dialog => dialog.dismiss());
  await button("发送要求");
  assert.equal(requests.length - initialCount, 7);
  assert.equal(await q(".is-offer .is-gen-grid figure").count(), 1);
  page.once("dialog", dialog => dialog.accept());
  await button("发送要求");
  await q(".is-msg.user").filter({hasText: redo}).waitFor();
  await q(".is-offer .is-gen-grid figure").waitFor();
  await q(".is-prompt button[aria-label='发送要求']").waitFor();
  assert.equal(plans.at(-1).prompt, redo);
  assert.equal(plans.at(-1).plan.mode, "auto");
  assert.equal(requests.length - initialCount, 8);
  await q('[title="保存草稿"]').click();
  await q("footer:has-text('草稿已保存')").waitFor();
  const sticker = await exported();
  assert.equal(sticker.layers.length, 1);
  assert.equal(sticker.layers[0].name, "红枫叶贴纸 · AI");
  if (output && process.env.STUDIO_MAPLE_PNG) {
    await (await inspect("KBDESIGN.JSON")).saveAs(path.join(output, "maple.kbdesign.json"));
    await (await inspect("PNG")).saveAs(path.join(output, "maple.png"));
    await screen("smart-maple");
  }
  console.log("Auto no-reference planning, live layer list, 6 and 1 independent images, persisted report OK");
  assert.deepEqual(errors, []);
  console.log("6 independent PNGs, editable text, file reopen, reference, preview, replacement, history, save, reload, chat download, follow-up, cancellation, file isolation, opaque and error handling OK");
} catch (e) {
  await screen("debug");
  console.log("Page errors", errors.map(e => e.slice(0,160)));
  throw e;
} finally {
  await browser.close();
}
