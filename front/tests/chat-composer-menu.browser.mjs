// All API/WebSocket responses are synthetic. No real model, account or project data is used.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const require = process.env.GOAL_TEST_TOOLS ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json")) : createRequire(import.meta.url);
const { chromium } = require("playwright");
const skills = JSON.parse(await readFile(new URL("../../backed/Resources/ChatSkills/catalog-v1.json", import.meta.url), "utf8"));
const artifacts = process.env.CHAT_TEST_ARTIFACTS ?? path.join(os.tmpdir(), "chat-composer-menu-evidence");
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = []; const sent = []; const pastedUploads = []; let uploads = 0; let goalState = null;
const ontologyContext = { "@type": "OntologyModel", sources: [{ "@type": "DatabaseConnection", label: "Available" }] };
let ontologyChecks = 0;
page.on("pageerror", error => errors.push(error.message));
await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
await page.route("**/api/**", async route => {
  const url = new URL(route.request().url()); const name = url.pathname; let body = [];
  if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" }, catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture", profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "fixture", name: "Fixture", model: "fixture" }] }] } } } };
  else if (name === "/api/v1/settings/ui") body = { theme: "light", language: "zh-CN" };
  else if (name.endsWith("/chat/skills")) body = skills;
  else if (name.endsWith("/sessions/list")) body = { sessions: [] };
  else if (name.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (name.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "name" };
  else if (name.endsWith("/agent-providers/environments")) body = [{ id: "codex", name: "Codex", installed: true, chat_supported: true, protocol: "app-server", command: "fixture", message: "" }];
  else if (name.endsWith("/codex-model-policy")) body = { models: [{ id: "fixture", name: "Fixture Codex", description: "", profile_name: null, supports_reasoning_effort: false, reasoning_efforts: [], is_builtin: true, image_input: "native" }], allowed_model_ids: ["fixture"], default_model_id: "fixture", allow_chat_model_override: true, allowed_reasoning_efforts: [], default_reasoning_effort: "", profile_models: [] };
  else if (name.endsWith("/image-ocr-policy")) body = { enabled: false, native_image_input_enabled: true };
  else if (name === "/api/v1/ontology/11/database-context") {
    assert.equal(route.request().method(), "POST");
    body = ++ontologyChecks === 1
      ? { text: JSON.stringify(ontologyContext), included: 1, unavailable: 1, limited: 0 }
      : { text: "", included: 0, unavailable: 0, limited: 0 };
  }
  else if (name === "/api/v1/code-repositories/projects") body = [{ id: 11, name: "fixture", display_name: "测试项目", root_path: "fixture", repositories: [], repository_count: 0 }];
  else if (name.endsWith("/git/status")) body = { project_id: 11, repositories: [], state: "ready", message: "" };
  else if (name === "/api/v1/code-runtime/projects/11") body = { project_id: 11, profiles: [], runs: [] };
  else if (/\/sessions\/[^/]+\/goal\/end$/.test(name)) {
    assert.equal(route.request().postDataJSON().expected_version, goalState.version);
    goalState={...goalState,status:"ended",version:goalState.version+1}; body={goal:goalState};
  }
  else if (/\/sessions\/[^/]+\/goal$/.test(name)) body = { goal: goalState };
  else if (/\/sessions\/[^/]+$/.test(name)) body = { id: name.split("/").at(-1), title: "Fixture", messages: [], preferences: { agent: "codex", codex_model_id: "fixture" }, project_id: 11 };
  else if (["/api/v1/chat/attachments/files", "/api/v1/chat/attachments/images"].includes(name) && route.request().method() === "POST") {
    const request = route.request();
    const form = await new Response(request.postDataBuffer(), { headers: { "content-type": request.headers()["content-type"] } }).formData();
    const file = form.get("file");
    assert.ok(file instanceof File);
    const isImage = name.endsWith("/images");
    pastedUploads.push({ name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())], isImage });
    if (!isImage) uploads++;
    body = { id: pastedUploads.length === 1 ? "fixture-document" : `fixture-attachment-${pastedUploads.length}`, file_name: file.name, content_type: file.type, size_bytes: file.size, kind: "document", extraction_status: "ready" };
  }
  else if (name.startsWith("/api/v1/chat/attachments/files/")) body = { ok: true };
  await route.fulfill({ json: body });
});
await page.routeWebSocket("**/api/v1/chat/ws*", socket => socket.onMessage(message => {
  const request=JSON.parse(String(message)); sent.push(request);
  if(request.goal) goalState={id:"fixture-goal",objective:request.goal.objective,status:"complete",tokensUsed:19649,timeUsedSeconds:11,version:2,running:false,stopReason:null,tokenBudget:10000000};
  socket.send(JSON.stringify({ type: "content", content: request.message === "继续提问" ? "空本体照常回复" : "合成响应" }));
  socket.send(JSON.stringify({ type: "completed" }));
}));
const base = process.env.CHAT_TEST_URL ?? "http://127.0.0.1:3782/chat";
const plus = () => page.getByRole("button", { name: "添加到聊天", exact: true });
const menu = () => page.getByRole("menu", { name: "添加到聊天", exact: true });
const editor = () => page.locator('[contenteditable="true"]:visible').first();
async function open() { await plus().click(); await menu().waitFor(); }
try {
  await page.goto(base);
  await editor().waitFor({ timeout: 60000 });
  await open();
  assert.equal(await menu().getByRole("menuitem", { name: /^目标模式/ }).isDisabled(), true);
  await page.keyboard.press("Escape"); await menu().waitFor({ state: "detached" });
  assert.equal(await plus().evaluate(element => element === document.activeElement), true);
  await page.goto(`${base}?project=11&new=desktop`);
  await editor().waitFor();
  assert.equal(await page.getByRole("group", { name: "输出形式" }).count(), 0);
  assert.equal(await page.getByRole("textbox", { name: "目标 Token 预算" }).count(), 0);
  await page.screenshot({ path: path.join(artifacts, "composer-desktop.png") });
  await editor().locator("xpath=ancestor::form").screenshot({ path: path.join(artifacts, "composer-desktop-detail.png") });
  await editor().fill("保留我的草稿");
  await open();
  await page.screenshot({ path: path.join(artifacts, "composer-menu-desktop.png") });
  await menu().getByRole("menuitem", { name: /^目标模式/ }).click();
  const setup = page.getByRole("dialog", { name: "设置目标模式", exact: true });
  await setup.waitFor();
  assert.equal(await setup.getByRole("button", { name: "启用目标", exact: true }).isDisabled(), true);
  await setup.getByRole("textbox", { name: "目标与验收标准" }).fill("完成接口并通过测试");
  await setup.getByRole("button", { name: "启用目标", exact: true }).click();
  await page.getByRole("button", { name: "取消目标模式", exact: true }).waitFor();
  assert.equal(await editor().innerText(), "保留我的草稿"); assert.equal(sent.length, 0);
  await page.getByRole("button", { name: "取消目标模式", exact: true }).click();
  await editor().fill("/目标");
  await page.getByRole("option", { name: /^目标模式/ }).waitFor();
  await editor().press("Enter"); await setup.waitFor();
  await setup.getByRole("textbox", { name: "目标与验收标准" }).fill("通过斜杠选择目标");
  await setup.getByRole("button", { name: "启用目标", exact: true }).click();
  assert.equal(sent.length, 0);
  await open();
  const chooser = page.waitForEvent("filechooser");
  await menu().getByRole("menuitem", { name: /^文件和图片/ }).click();
  await (await chooser).setFiles({ name: "说明.md", mimeType: "text/markdown", buffer: Buffer.from("# 合成资料") });
  await page.getByText("说明.md", { exact: true }).waitFor(); assert.equal(uploads, 1);
  await editor().fill("执行这个目标"); await editor().press("Enter");
  await page.waitForFunction(() => document.body.innerText.includes("合成响应"));
  assert.equal(sent.length, 1); assert.equal(sent[0].goal.action, "start"); assert.equal(sent[0].goal.token_budget, undefined); assert.equal(sent[0].goal.objective, "通过斜杠选择目标");
  assert.deepEqual(sent[0].document_attachment_ids, ["fixture-document"]);
  await page.getByRole("button", {name:"取消目标模式",exact:true}).waitFor({state:"detached"});
  await page.waitForTimeout(2200);
  assert.equal(await page.getByRole("button",{name:/目标.*已完成/}).count(),0);
  await open(); await menu().getByRole("menuitem",{name:/^目标模式/}).click(); await setup.waitFor();
  await setup.getByText("已完成：通过斜杠选择目标",{exact:true}).waitFor();
  await page.screenshot({path:path.join(artifacts,"goal-completed-delete-desktop.png")});
  await setup.getByRole("button",{name:"删除目标",exact:true}).click(); await setup.waitFor({state:"detached"});
  await editor().fill("下一条普通聊天"); await editor().press("Enter");
  await page.waitForFunction(()=>document.body.innerText.includes("下一条普通聊天"));
  assert.equal(sent.length,2); assert.equal(sent[1].goal,undefined,"next ordinary message has no goal payload");
  goalState=null;
  await page.goto(`${base}?project=11&new=mobile`);
  await page.setViewportSize({ width: 390, height: 844 });
  await editor().waitFor(); await editor().fill("手机上的草稿");
  await open();
  const bounds = await menu().boundingBox(); assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 390);
  await page.screenshot({ path: path.join(artifacts, "composer-menu-mobile.png") });
  await menu().getByRole("menuitem", { name: /^可视化/ }).click();
  await page.getByRole("dialog", { name: "选择图形与来源" }).waitFor();
  await page.getByRole("button", { name: "关闭图形选择", exact: true }).click();
  await open(); await menu().getByRole("menuitem", { name: /^技能/ }).click();
  const skillsMenu = page.getByRole("listbox", { name: "主动调用技能" });
  await skillsMenu.getByRole("option", { name: /需求追问/ }).click();
  await page.keyboard.press("Escape");
  assert.equal(await editor().innerText(), "手机上的草稿");
  await page.getByRole("button", { name: "移除技能 需求追问", exact: true }).click();
  await editor().fill("/goal"); await editor().press("Tab"); await setup.waitFor();
  await setup.getByRole("textbox", { name: "目标与验收标准" }).fill("手机目标");
  await page.screenshot({ path: path.join(artifacts, "goal-setup-mobile.png") });
  await setup.getByRole("button", { name: "启用目标", exact: true }).click();
  await page.screenshot({ path: path.join(artifacts, "composer-selected-mobile.png") });
  assert.equal(await page.getByRole("textbox", { name: "目标 Token 预算" }).count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.goto(`${base}?project=11&new=clipboard`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const input = editor();
  await input.waitFor();
  await input.fill("原草稿");
  const paste = files => input.evaluate((element, entries) => {
    const clipboard = new DataTransfer();
    for (const [name, type, bytes] of entries) clipboard.items.add(new File([Uint8Array.from(bytes)], name, { type }));
    clipboard.items.add("剪贴板文件的附带文本", "text/plain");
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, files);
  const beforeEmptyPaste = pastedUploads.length;
  await paste([["空文件.txt", "text/plain", []]]);
  await page.getByRole("alert").filter({ hasText: "文件为空或无法读取" }).waitFor();
  assert.equal(pastedUploads.length, beforeEmptyPaste);
  assert.equal(await input.innerText(), "原草稿");

  const clipboardFiles = [
    ["中文.txt", "text/plain", [...Buffer.from("中文 TXT")]],
    ["标题.md", "text/markdown", [...Buffer.from("# Markdown")]],
    ["表单.docx", "", [80, 75, 3, 4, 1]],
    ["截图.png", "application/octet-stream", [137, 80, 78, 71, 13, 10, 26, 10]],
  ];
  await paste(clipboardFiles);
  for (const [name] of clipboardFiles) {
    await page.getByRole("button", { name: `移除 ${name}`, exact: true }).waitFor();
  }
  assert.deepEqual(pastedUploads.slice(beforeEmptyPaste).sort((a, b) => a.name.localeCompare(b.name)),
    clipboardFiles.map(([name, , bytes]) => ({ name, bytes, isImage: name.endsWith(".png") })).sort((a, b) => a.name.localeCompare(b.name)));
  assert.equal(await input.innerText(), "原草稿");

  await page.goto(`${base}?project=11&new=ontology`);
  await editor().waitFor();
  const beforeOntology = sent.length;
  await editor().fill("/on");
  await page.getByRole("button", { name: "附带项目本体数据库 /ontology", exact: true }).waitFor();
  await editor().press("Enter");
  await page.getByRole("button", { name: "移除本轮本体数据库" }).waitFor();
  assert.equal(ontologyChecks, 0);
  assert.equal(sent.length, beforeOntology);
  await editor().fill("检查数据库");
  await editor().press("Enter");
  await page.getByRole("status").filter({ hasText: "已附带 1 个可用数据库组件，已跳过 1 个不可用连接" }).waitFor();
  await page.getByText("合成响应", { exact: true }).waitFor();
  assert.equal(sent.at(-1).message, `检查数据库\n\n${JSON.stringify(ontologyContext)}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await editor().fill("/onto");
  const ontologyOption = page.getByRole("button", { name: "附带项目本体数据库 /ontology", exact: true });
  const ontologyBounds = await ontologyOption.boundingBox();
  assert.ok(ontologyBounds && ontologyBounds.x >= 0 && ontologyBounds.x + ontologyBounds.width <= 390);
  await editor().fill("/ontology 继续提问");
  await editor().press("Enter");
  await page.getByRole("status").filter({ hasText: "本轮未附带本体数据库" }).waitFor();
  await page.getByText("空本体照常回复", { exact: true }).waitFor();
  assert.equal(ontologyChecks, 2);
  assert.equal(sent.at(-1).message, "继续提问");

  assert.deepEqual(errors, []);
  console.log(`Passed: Ctrl+V file routing, byte preservation and empty-file handling, compact plus menu, disabled goal explanation, Escape/focus, goal via plus and Chinese/English slash, server-configured budget omitted from sent request, file chooser/upload, skill menu, visualization dialog, one-shot goal clearing, completed goal hidden and deleted in dialog, next ordinary request has no goal, no implicit sends, /ontology suggestion, /on alias, empty ontology context and desktop/mobile layout. Screenshots: ${artifacts}`);
} catch (error) { await page.screenshot({ path: path.join(artifacts, "failure.png") }); throw error; }
finally { await browser.close(); }
