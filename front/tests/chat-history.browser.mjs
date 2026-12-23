import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import path from "node:path";
const require = createRequire(process.env.GOAL_TEST_TOOLS ? path.resolve(process.env.GOAL_TEST_TOOLS, "package.json") : import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: {width: 1540, height: 950} });
const errors = [], sent = [], requests = [];
const url = process.env.CHAT_TEST_URL ?? "http://127.0.0.1:3782/chat";
let history, failOlder = false, socket;
const makeRow = i => ({
  id: i * 3, role: i % 2 ? "user" : "assistant", created_at: "2026-11-16T13:00:00Z",
  content: i % 2 ? "问题 " + i + " 测试文本" : "回答 " + i + "\n\n" + "动态高度正文。\n\n".repeat(i % 7)
});
page.on("console", m=>{
  if(m.type()==="error" && /same key|Maximum update depth|flushSync|hydration/i.test(m.text())) errors.push(m.text().slice(0,350));
});
page.setDefaultTimeout(9000);
page.setDefaultNavigationTimeout(60000);
page.on("pageerror",error=>errors.push(error.stack?.slice(0,450) || error.message));
await page.addInitScript(()=>localStorage.setItem("aiagent.frontend-onboarding.completed","true"));
await page.route("**/api/**", async route => {
  const url = new URL(route.request().url()), name = url.pathname;
  let body = [];
  if (name.endsWith("/settings/ui")) body = {theme:"light",language:"zh-CN"};
  else if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" }, catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture", profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "fixture", name: "Fixture", model: "fixture" }] }] } } } };
  else if (name.endsWith("/sessions/list")) body = { sessions: [] };
  else if (name.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (name.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "name" };
  else if (name.endsWith("/agent-providers/environments")) body = [{ id: "codex", name: "Codex", installed: true, chat_supported: true, protocol: "app-server", command: "fixture", message: "" }];
  else if (name.endsWith("/codex-model-policy")) body = { models: [{ id: "fixture", name: "Fixture Codex", description: "", profile_name: null, supports_reasoning_effort: false, reasoning_efforts: [], is_builtin: true, image_input: "native" }], allowed_model_ids: ["fixture"], default_model_id: "fixture", allow_chat_model_override: true, allowed_reasoning_efforts: [], default_reasoning_effort: "", profile_models: [] };
  else if (name.endsWith("/image-ocr-policy")) body = { enabled: false, native_image_input_enabled: true };
  else if (name === "/api/v1/code-repositories/projects") body = [{ id: 11, name: "fixture", display_name: "测试项目", root_path: "fixture", repositories: [], repository_count: 0 }];
  else if (name.endsWith("/git/status")) body = { project_id: 11, repositories: [], state: "ready", message: "" };
  else if (name === "/api/v1/code-runtime/projects/11") body = {project_id:11,profiles:[],runs:[]};
  else if (/\/sessions\/long-\d+\/questions$/.test(name)) {
    body = history.filter(row => row.role === "user" && row.id < Number(url.searchParams.get("before_message_id")))
      .map(row => ({id: row.id, preview: row.content.slice(0,120)}));
  } else if (/\/sessions\/long-\d+$/.test(name)) {
    const params = url.searchParams;
    requests.push(Object.fromEntries(params));
    const before = Number(params.get("before_message_id")), from = Number(params.get("from_message_id"));
    const after = Number(params.get("after_message_id")), limit = Number(params.get("limit"));
    if (before && failOlder) {
      failOlder = false;
      return route.fulfill({status:503,json:{message:"模拟失败"}});
    }
    const messages = after ? history.filter(r=>r.id>after) : from ? history.filter(r=>r.id>=from).slice(0,limit)
      : history.filter(r=>!before || r.id<before).slice(-limit);
    body = {id:name.split("/").at(-1), project_id:11, preferences:{agent:"codex",codex_model_id:"fixture"},
      message_count:history.length, messages, messages_after_id: after || undefined,
      previous_message_id: !after ? history[history.indexOf(messages[0])-1]?.id : undefined};
  }
  await route.fulfill({json:body});
});
await page.routeWebSocket("**/api/v1/chat/ws*",ws=>ws.onMessage(raw=>{
  socket = ws;
  sent.push(JSON.parse(String(raw)));
  for(const type of ["delivery_accepted","delivery_started","content"])
    socket.send(JSON.stringify({type,content:type==="content"?"流式输出":""}));
}));
const box = page.locator("[data-chat-history]");
const rail = page.locator('nav[aria-label="会话导航"] > div');
const row = n => page.locator('[data-chat-message="' + n*3 + '"]');
const offset = n => row(n).evaluate(el=>el.getBoundingClientRect().top-el.closest("[data-chat-history]").getBoundingClientRect().top);
const scroll = top => box.evaluate((el,y)=>{el.scrollTop=y;}, top);
const settle = () => page.waitForTimeout(380);
async function open(n) {
  requests.length = 0;
  history = Array.from({length:n},(_,i)=>makeRow(i+1));
  const start = Date.now();
  await page.goto(url+"?session=long-"+n,{waitUntil:"domcontentloaded"});
  await row(n).waitFor();
  const elapsed = Date.now()-start;
  await settle();
  assert.deepEqual(requests,[{limit:"50"}]);
  const rows = await page.locator("[data-chat-message]").count();
  const nodes = await page.locator("*").count();
  console.log({n,elapsed,rows,nodes});
  assert.ok(rows < 24 && nodes < 1700);
  assert.ok(await box.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<3));
}
async function jumpToFirst() {
  await rail.evaluate(el=>{el.scrollTop=0;});
  await rail.getByRole("button",{name:/^跳转到第 1 条提问/}).click();
  await row(1).waitFor();
  await settle();
  assert.ok(Math.abs(await offset(1)-16)<3);
}
try {
  for (let run=0; run<Number(process.env.CHAT_BENCH_RUNS ?? 1); run++) {
    await open(100);
    await open(500);
    await open(1000);
  }
  failOlder = true;
  await scroll(0);
  await page.getByText("历史消息加载失败，点击重试").waitFor();
  const y = await offset(951);
  await page.getByText("历史消息加载失败，点击重试").click();
  await row(950).waitFor();
  await settle();
  assert.ok(Math.abs(await offset(951)-y)<3, "prepend shifted the first visible message");
  assert.deepEqual(requests.at(-1),{before_message_id:"2853",limit:"50"});
  await jumpToFirst();
  assert.deepEqual(requests.at(-1),{from_message_id:"3",limit:"50"});
  // Read forward across the gap between a directly loaded page and the latest page.
  await rail.evaluate(el=>{el.scrollTop=20*36;});
  await rail.getByRole("button",{name:/^跳转到第 25 条提问/}).click();
  await row(49).waitFor();
  await settle();
  await box.evaluate(el=>{el.scrollTop+=60;});
  await row(51).waitFor();
  assert.ok(requests.some(r=>r.from_message_id==="151"),"read forward from the last loaded ID");
  await jumpToFirst();
  await scroll(580);
  await settle();
  const anchor = await box.evaluate(el=>{
    const top = el.getBoundingClientRect().top;
    const visible = [...el.querySelectorAll("[data-chat-message]")].find(row=>row.getBoundingClientRect().bottom>top);
    return [Number(visible.dataset.chatMessage)/3,visible.getBoundingClientRect().top-top];
  });
  await page.reload({waitUntil:"domcontentloaded"});
  await row(anchor[0]).waitFor();
  await settle();
  assert.ok(Math.abs(await offset(anchor[0])-anchor[1])<3,"restore offset");
  await open(102);
  const editor = page.locator('[contenteditable="true"]:visible').first();
  await editor.fill("长会话流式检查");
  await editor.press("Enter");
  await page.locator("[data-chat-stream]").filter({hasText:"流式输出"}).waitFor();
  await settle();
  await row(102).evaluate(el=>{
    window.historyChanges = 0;
    new MutationObserver(changes=>{window.historyChanges+=changes.length}).observe(el,{childList:true,subtree:true,characterData:true});
  });
  for (let i=0;i<6;i++) socket.send(JSON.stringify({type:"content",content:"增量内容 "+i+"\n\n"}));
  await page.getByText(/增量内容 5/).first().waitFor();
  await settle();
  assert.equal(await page.evaluate(()=>window.historyChanges),0);
  assert.ok(await box.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<4),"stream should follow when at bottom");
  await scroll(2100);
  await settle();
  const reading = await box.evaluate(el=>el.scrollTop);
  socket.send(JSON.stringify({type:"content",content:"新段落。\n\n".repeat(80)}));
  await settle();
  assert.ok(Math.abs(await box.evaluate(el=>el.scrollTop)-reading)<3,"stream should not pull reader away");
  socket.send(JSON.stringify({type:"completed"}));
  await settle();
  await open(101);
  failOlder = true;
  await scroll(0);
  await page.getByText("历史消息加载失败，点击重试").waitFor();
  await row(52).getByRole("button",{name:/重试|Retry/}).click();
  await page.waitForTimeout(600);
  assert.equal(sent.at(-1)?.message,makeRow(51).content);
  assert.equal(requests.filter(r=>r.before_message_id==="156").length,2);
  assert.deepEqual(errors,[]);
  console.log("PASS pagination, DOM bounds, streaming, cross-page retry, position and navigation");
} catch(error) {
  console.error(requests.slice(-6),errors.slice(-2),await box.evaluate(el=>[el.scrollTop,el.scrollHeight,el.clientHeight, ...Array.from(el.querySelectorAll("[data-chat-message]"),m=>m.dataset.chatMessage)]).catch(()=>null));
  if(process.env.CHAT_TEST_ARTIFACTS) {
    await mkdir(process.env.CHAT_TEST_ARTIFACTS,{recursive:true});
    await page.screenshot({path:path.join(process.env.CHAT_TEST_ARTIFACTS,"history-failure.png")});
  }
  throw error;
} finally { await browser.close(); }
