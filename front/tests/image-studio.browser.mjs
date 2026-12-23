// Run against a local Next dev server. Intercept the entire business API and every chat socket.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
const require = createRequire(
  process.env.AIAGENT_BROWSER_TOOLS ? path.resolve(process.env.AIAGENT_BROWSER_TOOLS, "package.json") : import.meta.url,
);
const { chromium } = require("playwright");
const base = process.env.STUDIO_TEST_URL || "http://127.0.0.1:3782";
assert.match(base, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
const browser = await chromium.launch({ channel: "msedge", headless: true });
const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const errors = [],
  log = [],
  apiCalls = [];
const screen = async (name) => {
  if (process.env.STUDIO_CAPTURE) await p.screenshot({ path: path.join(process.env.STUDIO_CAPTURE, "kb-" + name + ".png") });
};
try {
  p.setDefaultTimeout(7500);
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.log(e.message.slice(0, 160));
  });
  // Simulate a browser restoring an open non-modal dialog before React's passive effect.
  await p.addInitScript(() => {
    const appendChild = Node.prototype.appendChild;
    Node.prototype.appendChild = function (node) {
      const inserted = appendChild.call(this, node);
      if (node instanceof HTMLDialogElement && node.matches(".is-modal") && !node.open) {
        node.dataset.restored = "1";
        node.open = true;
      }
      return inserted;
    };
  });
  const projects = [
    {
      id: 1,
      name: "demo",
      display_name: "标准 MES",
      repositories: [
        { id: 2, project_id: 1, name: "demo-web", display_name: "前端工程" },
        { id: 3, name: "demo-api" },
      ],
    },
  ];
  const session = { id: "s1", title: "视觉设计", project_id: 1 };
  let history = [{ id: 3, role: "assistant", content: "历史会话测试" }];
  let colleague = false, visible = true;
  let completeMerge;
  let stored,
    head = "a".repeat(40);
  await p.route("**/api/**", async (r) => {
    const req = r.request(),
      key = new URL(req.url()).pathname.split("/api/v1/")[1] || "";
    const data = req.postData() && req.headers()["content-type"]?.includes("json") ? req.postDataJSON() : {};
    const op = key.split("/").pop();
    let json = {};
    if (key === "auth/status")
      json = colleague
        ? { authenticated: true, role: "user", username: "second", user_id: "second", is_admin: false }
        : { authenticated: true, role: "admin", username: "sample", user_id: "test", is_admin: true };
    if (key === "code-repositories/projects") json = visible ? projects : [];
    if (key.endsWith("/git/branches"))
      json = { current_branch: "main", local_branches: ["main"], remote_branches: ["origin/main", ...(stored ? ["origin/" + stored.target] : [])] };
    if (key === "sessions/list") json = { sessions: [session] };
    if (key === "sessions/project-preferences") json = { preferences: [] };
    if (key === "chat/sidebar-preference") json = { project_sort_mode: "recent" };
    if (key === "agent-providers/environments") json = [];
    if (key === "chat/skills" || key.includes("resource-tree")) json = [];
    if (key.includes("settings")) return r.fulfill({ status: 503, json: { message: "fixture" } });
    if (key === "sessions/create") json = session;
    if (key === "sessions/s1") json = { ...session, messages: history };
    if (key === "knowledge/list") json = [];
    if (key === "agent-providers/codex-model-policy")
      json = {
        models: [{ id: "c1", name: "Codex", image_input: "native" }],
        allowed_model_ids: ["c1"],
        default_model_id: "c1",
        default_reasoning_effort: "medium",
      };
    if (key === "image-studio/generate") {
      assert.equal(new URL(req.url()).searchParams.get("operation"), "plan");
      assert.equal(data.plan.mode, "auto");
      return r.fulfill({ json: {intent: "edit", summary: "编辑画布上已有图层", style: "", layers: []} });
    }
    if (key.startsWith("image-studio/")) {
      apiCalls.push([op, data]);
      if (op === "tree") json = { head, entries: data.directory === "" ? [{ name: "docs", folder: true }] : [] };
      if (op === "commit") {
        stored = data;
        json = { target: data.target, sha: "b".repeat(40), ticket: "temporary", pushed: false };
      }
      if (op === "push") {
        head = "b".repeat(40);
        json = { target: data.target, sha: head, pushed: true, ticket: "" };
      }
      if (op === "watch") {
        const a = JSON.parse(Buffer.from(stored.files[0].content, "base64"));
        a.layers.at(-1).text = "外部修改";
        json = { head, hash: "v2", content: data.stamp ? "" : Buffer.from(JSON.stringify(a)).toString("base64") };
      }
    }
    if (key === "chat/active-sessions") json = [];
    if (key.includes("directory")) json = { contacts: [], rooms: [], projects: [] };
    await r.fulfill({ json });
  });
  await p.routeWebSocket(/\/api\//, (ws) => {
    ws.onMessage((data) => {
      if (!ws.url().includes("chat/ws")) return;
      const req = JSON.parse(data);
      log.push(req);
      const send = (type, content) => ws.send(JSON.stringify({ type, content }));
      const fence = String.fromCharCode(96).repeat(3);
      if (req.message.endsWith("帮我生成一张卡通图") || req.message.endsWith("验证锁定")) {
        const { layers } = JSON.parse(req.message.split("当前工程 ").at(-1).split("\n用户需求：")[0]);
        const ellipse = (name, x, y, w, h, fill) => ({ op: "add", kind: "ellipse", props: { name, x, y, w, h, fill } });
        const items = [
          { op: "add", kind: "rect", props: { name: "夜空", w: 1920, h: 1080, fill: "#193461" } },
          ...Array.from({ length: 55 }, (_, i) => ellipse("星光", (i * 157) % 1900, (i * 67) % 1050, 10, 10, "#ffe599")),
          ellipse("左耳", 635, 190, 200, 200, "#efb583"),
          ellipse("右耳", 1085, 190, 200, 200, "#efb583"),
          ellipse("小熊", 630, 260, 660, 560, "#ffedcc"),
          ellipse("左眼", 805, 470, 44, 60, "#482f19"),
          ellipse("右眼", 1071, 470, 44, 60, "#482f19"),
          ellipse("鼻子", 920, 550, 80, 54, "#482f19"),
        ];
        if (req.message.endsWith("验证锁定"))
          items.splice(1, items.length, { op: "update", id: layers[0].id, props: { fill: "#000000" } });
        const reply =
          "画一只小熊。\n" + fence + "kbdesign\n" + items.map((x) => JSON.stringify(x, null, 2)).join("\n") + "\n" + fence;
        history = [
          { id: 4, role: "user", content: req.message },
          { id: 5, role: "assistant", content: reply },
        ];
        send("content", reply.slice(0, 120));
        send("completed", reply);
        return;
      }
      if (req.message.endsWith("再加一层")) {
        const add = { op: "add", kind: "text", props: { name: "第二轮标题", text: "第二轮", x: 50, y: 50 } };
        send("completed", fence + "kbdesign\n" + JSON.stringify(add) + "\n" + fence);
        return;
      }
      const first =
        "我为你创建了两个图层。\n" +
        fence +
        "kbdesign\n" +
        JSON.stringify({ op: "add", kind: "rect", props: { x: 0, y: 0, w: 1920, h: 1080, fill: "#12366a", name: "夜空" } }) +
        "\n";
      const second =
        JSON.stringify({
          op: "add",
          kind: "text",
          props: {
            x: 140,
            y: 190,
            w: 1300,
            h: 230,
            text: "连接未来",
            size: 165,
            fill: "#ffffff",
            bold: true,
            name: "主标题",
          },
        }) +
        "\n" +
        fence;
      if (req.message.endsWith("验证旧版本")) {
        const { layers } = JSON.parse(req.message.split("当前工程 ").at(-1).split("\n用户需求：")[0]);
        const title = layers.find(l => l.name === "主标题");
        const conflict = { op: "update", id: title.id, props: { text: "AI 标题" } };
        const reply = fence + "kbdesign\n" + JSON.stringify(conflict) + "\n" + fence;
        setTimeout(() => send("completed", reply), 1200);
        return;
      }
      if (req.message.endsWith("保留人工叠加")) {
        completeMerge = () => send("completed", first + second);
        return;
      } else send("content", first);
      setTimeout(() => {
        send("content", second);
        send("done", first + second);
        send("completed", "");
      }, 1100);
    });
  });
  const q = (s) => p.locator(s),
    click = (s) => q(s).first().click(),
    btn = (name) => p.getByRole("button", { name, exact: true }).first().click(),
    label = (name) => p.getByLabel(name, { exact: true }).first();
  await p.goto(base + "/chat", { timeout: 90000, waitUntil: "domcontentloaded" });
  const nav = q('nav[aria-label="工作台导航"] a');
  await nav.first().waitFor({ timeout: 30000 });
  assert.equal(await nav.nth(0).getAttribute("href"), "/chat");
  assert.equal(await nav.nth(1).getAttribute("href"), "/image-studio");
  await nav.nth(1).click();
  await q(".is-board canvas").waitFor({ timeout: 30000 });
  await p.waitForTimeout(800);
  await screen("desktop");
  assert.equal(await q(".is-board canvas").first().getAttribute("width"), "1920");
  await btn("新建画布");
  await q("dialog:modal input").first().fill("海报");
  await btn("创建");
  await label("矩形").click();
  const pos = await q(".is-board").boundingBox();
  async function drag(x, y, w, h) {
    await p.mouse.move(pos.x + x, pos.y + y);
    await p.mouse.down();
    await p.mouse.move(pos.x + x + w, pos.y + y + h, { steps: 6 });
    await p.mouse.up();
  }
  await drag(40, 40, 130, 95);
  await q(".is-layer:has-text('矩形')").waitFor();
  await label("文字").click();
  await click(".is-board");
  await label("文字内容").fill("中文标题");
  await btn("画笔");
  await drag(120, 60, 100, 80);
  await q(".is-layer:has-text('画笔')").waitFor();
  await click('[title="撤销"]');
  assert.equal(await q(".is-layer:has-text('画笔')").count(), 0);
  await click('[title="重做"]');
  await click('[title="新建图层组"]');
  await p.waitForTimeout(600);
  await screen("layers");
  await p.reload();
  await q(".is-layer:has-text('画笔')").waitFor({ timeout: 15000 });
  const downloads = {};
  for (const type of ["PNG", "JPEG", "WEBP", "SVG", "KBDESIGN.JSON", "PSD"]) {
    await click('[title="导出"]');
    const dl = p.waitForEvent("download", { timeout: 15000 });
    await q("dialog button").filter({ hasText: type }).first().click();
    const item = await dl;
    downloads[type] = fs.readFileSync(await item.path());
    assert(downloads[type].length > 80, type);
  }
  const doc = JSON.parse(downloads["KBDESIGN.JSON"]);
  assert(doc.layers.some((l) => l.text === "中文标题"));
  assert.equal(downloads.PSD.subarray(0, 4).toString(), "8BPS");
  await q('input[type=file][accept*="kbdesign"]').setInputFiles({
    name: "像素验证.psd",
    mimeType: "image/vnd.adobe.photoshop",
    buffer: downloads.PSD,
  });
  await q(".is-tabs .active:has-text('像素验证')").waitFor();
  assert((await q(".is-layer").count()) >= 3);
  console.log("manual editing, history, reload and six exports OK");
  await q('input[type=file][accept*="kbdesign"]').setInputFiles({
    name: "重开.kbdesign.json",
    mimeType: "application/json",
    buffer: downloads["KBDESIGN.JSON"],
  });
  await q(".is-tabs .active:has-text('重开')").waitFor();
  await click('[title="选择项目与设计位置"]');
  await q("dialog select").nth(1).selectOption("2");
  await q("dialog .is-folders button").first().click();
  await btn("在这里新建 design");
  await btn("确认设计位置");
  await btn("聊天");
  await label("项目会话").selectOption("s1");
  await q(".is-msg:has-text('历史会话测试')").waitFor();
  await label("设计要求").fill("请改成蓝色海报");
  await btn("发送要求");
  await q(".is-preview:has-text('生成预览中')").waitFor();
  await q(".is-preview:has-text('AI 提案')").waitFor();
  await q("small:has-text('编辑画布上已有图层')").waitFor();
  await screen("proposal");
  assert.equal(log[0].codex_sandbox_mode, "read-only");
  assert.equal(log[0].code_project_id, 1);
  assert(log[0].message.includes("中文标题"));
  await click(".is-preview button");
  await click(".is-switch button");
  await q(".is-layer:has-text('主标题')").waitFor();
  await click('[title="撤销"]');
  assert.equal(await q(".is-layer:has-text('主标题')").count(), 0);
  await click('[title="重做"]');
  await click('[title="Git 提交与推送"]');
  await btn("预览提交清单");
  await btn("确认提交所选");
  await q("dialog button").filter({ hasText: "推送至" }).click();
  await q("dialog").waitFor({ state: "detached" });
  assert.equal(stored.files.length, 1);
  assert.equal(stored.directory, "docs/design");
  assert(JSON.parse(Buffer.from(stored.files[0].content, "base64")).layers.some((l) => l.name === "主标题"));
  console.log("binding, session, live preview, apply and selected files OK");
  await q(".is-preview:has-text('外部文件变更')").waitFor();
  await click(".is-preview button");
  assert.equal(await label("文字内容").inputValue(), "外部修改");
  await click('[title="撤销"]');
  assert.equal(await label("文字内容").inputValue(), "连接未来");
  console.log("external file detection, preview and undo OK");
  await btn("聊天");
  await label("设计要求").fill("验证旧版本");
  await btn("发送要求");
  await click(".is-switch button");
  await label("文字内容").fill("我的更新");
  await btn("聊天");
  await q(".is-messages:has-text('文件已修改')").waitFor();
  assert.equal(await q(".is-preview").count(), 0);
  await btn("提案另存为新稿");
  await q(".is-tabs .active:has-text('重开 AI 提案')").waitFor();
  await click(".is-switch button");
  assert.equal(await label("文字内容").inputValue(), "AI 标题");
  await click('.is-tabs button[title="docs/design/重开.kbdesign.json"]');
  assert.equal(await label("文字内容").inputValue(), "我的更新");
  await btn("聊天");
  await label("设计要求").fill("验证取消");
  await btn("发送要求");
  await q(".is-preview:has-text('AI 提案')").waitFor();
  await btn("取消");
  await click(".is-switch button");
  assert.equal(await label("文字内容").inputValue(), "我的更新");
  console.log("stale assistant response and cancellation OK");
  await btn("聊天");
  await label("设计要求").fill("保留人工叠加");
  await btn("发送要求");
  await click(".is-switch button");
  await q(".is-preview").waitFor({ state: "detached" });
  await label("文字内容").fill("人工保留的标题");
  assert.equal(await label("文字内容").inputValue(), "人工保留的标题");
  assert.ok(completeMerge);
  completeMerge();
  await q(".is-preview:has-text('已合并手动修改')").waitFor();
  await click('[title="保存草稿"]');
  await q(".is-preview").waitFor({ state: "detached" });
  await q("footer:has-text('草稿已保存')").waitFor();
  await p.reload();
  await q(".is-layer:has-text('主标题')").nth(1).waitFor();
  assert.equal(await q(".is-preview").count(), 0);
  assert.equal(await q(".is-layer:has-text('主标题')").count(), 2);
  await click('[title="撤销"]');
  assert.equal(await q(".is-layer:has-text('主标题')").count(), 1);
  await q(".is-layer:has-text('主标题')").first().click();
  assert.equal(await label("文字内容").inputValue(), "人工保留的标题");
  console.log("manual and AI changes merged, explicit save and atomic undo OK");
  await btn("新建画布");
  await q("dialog input").first().fill("测试1");
  await btn("创建");
  await btn("聊天");
  const pixel = () =>
    q(".is-board canvas")
      .first()
      .evaluate((c) => Array.from(c.getContext("2d").getImageData(960, 420, 1, 1).data));
  await label("设计要求").fill("验证锁定");
  await btn("发送要求");
  await q(".is-error:has-text('第 2 条图层指令失败'):has-text('已锁定')").waitFor();
  assert.equal(await q(".is-preview").count(), 0);
  assert.deepEqual(await pixel(), [255, 255, 255, 255]);
  await btn("填入重试要求");
  assert.match(await label("设计要求").inputValue(), /已锁定/);
  await label("设计要求").fill("帮我生成一张卡通图");
  await btn("发送要求");
  await q(".is-preview:has-text('62 项')").waitFor();
  assert.match(log.at(-1).message, /当前只能使用 add/);
  assert.deepEqual(await pixel(), [255, 237, 204, 255]);
  await screen("cartoon");
  await q("footer:has-text('草稿已保存'):has-text('AI 提案待确认')").waitFor();
  await p.reload();
  await q(".is-preview:has-text('62 项')").waitFor({ timeout: 15000 });
  assert.equal(await label("项目会话").inputValue(), "s1");
  assert.deepEqual(await pixel(), [255, 237, 204, 255]);
  assert.equal(await q(".is-error:visible").count(), 0);
  console.log("completed proposal and session restored without applying or resending");
  p.once("dialog", d => d.accept());
  await click('.is-tabs .active [title="关闭标签"]');
  await q(".is-tabs .active:has-text('重开')").waitFor();
  await click('.is-filelist [title="docs/design/测试1.kbdesign.json"]');
  await q(".is-preview:has-text('62 项')").waitFor();
  assert.deepEqual(await pixel(), [255, 237, 204, 255]);
  await click('[title="选择项目与设计位置"]');
  await q('dialog [aria-label="本机设计文件"] button:has-text("测试1")').click();
  await q(".is-preview:has-text('62 项')").waitFor();
  await btn("取消");
  await btn("新会话");
  await label("项目会话").selectOption("s1");
  const sends = log.length;
  await btn("重新预览上次提案");
  await q(".is-preview:has-text('62 项')").waitFor();
  assert.equal(log.length, sends);
  await p.keyboard.press("Control+s");
  await click(".is-switch button");
  await q(".is-layer:has-text('小熊')").waitFor();
  await click('[title="撤销"]');
  assert.deepEqual(await pixel(), [255, 255, 255, 255]);
  console.log("locked background, retry, 62 cartoon layers, history preview and undo OK");
  await click('[title="重做"]');
  await q(".is-layer:has-text('小熊')").waitFor();
  await q("footer:has-text('草稿已保存')").waitFor();
  await p.reload();
  await q(".is-layer:has-text('小熊')").waitFor();
  assert.equal(await q(".is-preview").count(), 0);
  assert.deepEqual(await pixel(), [255, 237, 204, 255]);
  await click('[title="撤销"]');
  assert.deepEqual(await pixel(), [255, 255, 255, 255]);
  await click('[title="重做"]');
  assert.deepEqual(await pixel(), [255, 237, 204, 255]);
  await btn("聊天");
  await btn("找回旧版提案（仅另存）");
  await q(".is-offer:has-text('提案另存为新稿')").waitFor();
  assert.equal(await q(".is-preview").count(), 0);
  await btn("取消");
  assert.equal(log.length, sends);
  await q("footer:has-text('草稿已保存')").waitFor();
  await click(".is-switch button");
  await q(".is-layer:has-text('小熊')").first().click();
  await label("名称").fill("手工命名的小熊");
  await btn("聊天");
  await label("设计要求").fill("再加一层");
  await btn("发送要求");
  await q(".is-preview:has-text('AI 提案')").waitFor();
  const context = JSON.parse(log.at(-1).message.split("当前工程 ").at(-1).split("\n用户需求：")[0]);
  assert.equal(context.layers.length, 63);
  assert.ok(context.layers.some(l => l.name === "手工命名的小熊"));
  await btn("文件");
  await click(".is-popup button:has-text('保存草稿')");
  await q(".is-preview").waitFor({ state: "detached" });
  await click(".is-switch button");
  await q("footer:has-text('草稿已保存')").waitFor();
  await p.reload();
  await q(".is-layer:has-text('第二轮标题')").waitFor();
  assert.equal(await q(".is-layer").count(), 64);
  assert.equal(await q(".is-layer:has-text('手工命名的小熊')").count(), 1);
  console.log("AI -> manual -> AI, menu save and reopening the complete layer stack OK");
  visible = false;
  await p.reload();
  await q("footer:has-text('草稿已保存')").waitFor();
  assert.equal(await q(".is-tabs:has-text('测试1')").count(), 0);
  visible = true;
  await p.reload();
  await click('[title="选择项目与设计位置"]');
  await q("dialog select").nth(1).selectOption("2");
  await q("dialog select").nth(2).selectOption(stored.target);
  await q('dialog [aria-label="本机设计文件"] button:has-text("测试1")').click();
  await q(".is-tabs .active:has-text('测试1')").waitFor();
  await p.waitForFunction(() => document.querySelector(".is-board canvas")?.getContext("2d").getImageData(960,420,1,1).data[1] === 237);
  assert.equal(await q(".is-preview").count(), 0);
  assert.equal(apiCalls.filter(([op]) => op === "commit" || op === "push").length, 2);
  console.log("confirmed draft and local directory recovered after temporary project absence");
  colleague = true;
  await p.reload();
  await q(".is-board canvas").waitFor();
  assert.equal(await q(".is-tabs:has-text('测试1')").count(), 0);
  for (let index = 0; index < 2; index++) {
    await click('[title="选择项目与设计位置"]');
    await q('dialog:modal[data-restored="1"] select').nth(1).selectOption("2");
    assert.equal(await q('dialog [aria-label="本机设计文件"]').count(), 0);
    await p.keyboard.press("Escape");
    await q("dialog").waitFor({ state: "detached" });
  }
  console.log("second account isolation and modal reopen OK");
  colleague = false;
  await p.reload();
  await q(".is-tabs .active:has-text('测试1')").waitFor();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.keyboard.press("Escape");
  await p.waitForTimeout(350);
  await screen("mobile");
  assert((await q(".is-board").boundingBox()).width > 150);
  assert.equal(await q(".is-right:visible,.is-left:visible").count(), 0);
  await click('[title="AI 设计助手"]');
  await q(".is-conversation").waitFor();
  assert.deepEqual(errors, []);
} catch (e) {
  console.log((await p.locator("body").innerText()).slice(-580));
  await screen("error");
  throw e;
} finally {
  await browser.close();
}
