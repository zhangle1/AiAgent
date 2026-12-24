// Run against a local frontend. Intercept all API calls, including the chat transport.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";

const require = process.env.GOAL_TEST_TOOLS ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json")) : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(15000);
const screen = name => page.screenshot({ path: path.join(os.tmpdir(),"reading-" + name + ".png") });
const button = name => page.getByRole("button", { name, exact: true });
const errors = [], sent = [], images = [], sessions = [], attachments = [];
const book = { id: "a".repeat(32), title: "系统设计实践", category: "架构", description: "分区与幂等", importer: "读者甲", pages: 392, progress: null, created_at: new Date().toISOString() };
const library = [
  ["AI Agents in Action: Intelligent Workflows with LLMs, MCP, A2A, and More", "人工智能", "学习如何将工具调用、记忆和工作流组合起来，构建实用的智能体。", "陈思远", 392, 81],
  ["深入理解计算机系统", "计算机基础", "从一段程序的执行过程，理解计算机系统各层如何协同工作。", "李可", 737, 283],
  ["设计数据密集型应用", "系统设计", "从存储和检索出发，讨论分布式系统中的一致性与可靠性。", "周然", 614, 406],
  ["代码整洁之道", "软件工程", "从命名、函数和边界开始，写出容易理解和维护的代码。", "林夏", 388, 105],
  ["用户体验设计", "设计", "从用户调研到界面原型，梳理产品设计的核心方法。", "徐明", 260, 139],
  ["高性能 MySQL", "数据库", "结合实际查询，理解索引设计、性能分析与优化。", "许嘉", 650, 505],
  ["网络是怎样连接的", "网络", "", "许嘉", 326, 0],
  ["概率论与数理统计", "数学", "统计方法与应用。", "林夏", 372, 0],
  ["复杂产品中的长标题与排版测试".repeat(8), "其他", "完整简介".repeat(450), "很长的导入人名称".repeat(4), 1000, 0],
].map(([title, category, description, importer, pages, page], i) => ({
  ...book, title, category, description, importer, pages, id:(i + 6).toString(16).padStart(6,"0") + "0".repeat(26),
  progress:page ? {page,revision:1,updated_at:new Date(Date.now() - i*60000).toISOString()} : null,
}));
let showLibrary = true;
function fixture() {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count " + book.pages + " /Kids [" + Array.from({length:book.pages},(_,i)=> (4+i*2)+" 0 R").join(" ") + "] >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let i=1;i<=book.pages;i++) {
    const content = "0.1 0.3 0.6 rg 20 255 255 60 re f BT /F1 22 Tf 20 360 Td (Order processing) Tj 0 -32 Td /F1 12 Tf (Page " + i + " - idempotency) Tj 1 1 1 rg 20 -48 Td (A -> B -> C) Tj ET";
    objects.push("<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /MediaBox [0 0 " + (i===34 || i===37 ? "560 400" : "300 400") + "] /Contents " + (5+(i-1)*2) + " 0 R >>", "<< /Length "+ content.length +" >>\nstream\n"+content+"\nendstream");
  }
  let text="%PDF-1.4\n", xref="xref\n0 "+(objects.length+1)+"\n0000000000 65535 f \n";
  objects.forEach((object,i)=> { xref+=String(text.length).padStart(10,"0")+" 00000 n \n"; text+=(i+1)+" 0 obj\n"+object+"\nendobj\n"; });
  return Buffer.from(text+xref+"trailer\n<< /Size "+(objects.length+1)+" /Root 1 0 R >>\nstartxref\n"+text.length+"\n%%EOF\n");
}
const pdf = fixture();
page.on("pageerror", ex => errors.push(ex.message));
page.on("console", msg => { if (msg.type() === "error") console.warn(msg.text().slice(0,300)); });
await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
await page.route("**/api/**", async route => {
  const req = route.request(), url = new URL(req.url()), name = url.pathname;
  if (req.resourceType() === "eventsource") return route.fulfill({contentType:"text/event-stream",body:"retry: 60000\n\n"});
  let body = [];
  if (name.endsWith("/auth/status")) body = { authenticated: true, user_id: "fixture", username: "fixture", role: "admin" };
  else if (name === "/api/v1/settings") body = { ui: { theme: "light", language: "zh-CN", preferred_agent: "codex" }, catalog: { version: 1, services: { llm: { active_profile_id: "fixture", active_model_id: "fixture", profiles: [{ id: "fixture", name: "Fixture", models: [{ id: "fixture", name: "Fixture", model: "fixture" }] }] } } } };
  else if (name === "/api/v1/settings/ui") body = { theme: "light", language: "zh-CN" };
  else if (name.endsWith("/sessions/sidebar-preference")) body = { project_sort_mode: "name" };
  else if (name.endsWith("/agent-providers/environments")) body = [{ id: "codex", name: "Codex", installed: true, chat_supported: true, protocol: "app-server", command: "fixture", message: "" }];
  else if (name.endsWith("/codex-model-policy")) body = { models: [{ id: "fixture", name: "Fixture Codex", description: "", profile_name: null, supports_reasoning_effort: false, reasoning_efforts: [], is_builtin: true, image_input: "native" }], allowed_model_ids: ["fixture"], default_model_id: "fixture", allow_chat_model_override: true, allowed_reasoning_efforts: [], default_reasoning_effort: "", profile_models: [] };
  else if (name.endsWith("/image-ocr-policy")) body = { enabled: false, native_image_input_enabled: true };
  else if (name === "/api/v1/code-repositories/projects") body = [{ id: 11, name: "fixture", display_name: "测试项目", root_path: "fixture", repositories: [], repository_count: 0 }];
  else if (name.endsWith("/git/status")) body = { project_id: 11, repositories: [], state: "ready", message: "" };
  else if (name.endsWith("/sessions/list")) body = { sessions };
  else if (name.endsWith("/sessions/project-preferences")) body = { preferences: [] };
  else if (name.endsWith("/chat/skills")) body = [];
  else if (name.endsWith("/reading/books")) {
    if (req.method() === "POST") {
      assert.ok(req.postDataBuffer().includes(pdf));
      assert.ok(req.postDataBuffer().includes(Buffer.from("新书.pdf")));
    }
    body = req.method() === "POST" ? book : showLibrary ? [...library, book] : [book];
  }
  else if (name.endsWith("/books/"+book.id)) body = book;
  else if (name.endsWith("/pdf")) return route.fulfill({ body: pdf, contentType: "application/pdf" });
  else if (name.endsWith("/progress")) {
    const { page, revision } = req.postDataJSON();
    assert.equal(revision,book.progress?.revision ?? 0);
    body = book.progress = { page, revision: revision + 1, updated_at: new Date().toISOString() };
  } else if (name.endsWith("/attachments/images")) {
    const data = req.postDataBuffer();
    const file = data.subarray(data.indexOf(Buffer.from([255,216,255])), data.lastIndexOf(Buffer.from([255,217])) + 2);
    assert.ok(file.length>1500);
    images.push(file);
    body = { id: String(images.length), file_name: data.subarray(0,200).toString().match(/filename="([^"]+)"/)[1], content_type: "image/jpeg", size_bytes: file.length };
    attachments.push(body);
  } else if (name.includes("/attachments/read-")) return route.fulfill({ body: images[Number(name.split("/").at(-1))-1], contentType: "image/jpeg" });
  else if (/\/sessions\/read-[^/]+$/.test(name)) body = sessions.find(row => row.id === name.split("/").at(-1));
  await route.fulfill({ json: body ?? [] });
});
const visual = data => "\n\n```reading-visual\n" + JSON.stringify(data) + "\n```\n\n";
const bars = { type:"bars", title:"100 次下单中，客户端收到的结果", source:"示意", unit:"%",
  items:[{ label:"确认成功", value:70 },{ label:"明确失败", value:20 },{ label:"等待超时", value:10 }] };
const map = { type:"diagram", title:"一次下单涉及哪些组件？", source:"示意", group:"同一台服务器",
  hub:{label:"订单服务",detail:"协调下单"}, items:[{label:"库存模块",detail:"校验库存",via:"本地调用"},{label:"订单库",detail:"保存订单",via:"SQL"}],
  bridge:"HTTP 请求", outside:[{label:"支付平台",detail:"扣款"},{label:"物流平台",detail:"创建运单"}] };
const exchange = { type:"diagram", title:"下单请求与响应", source:"示意", group:"客户端与服务端",
  hub:{label:"客户端",detail:"等待确认"}, items:[{label:"订单服务",detail:"已写入数据库",via:"请求 A",reply:"订单 618"}],note:"响应丢失时，订单仍可能已创建" };
const pageExample = "第 10–11 页讨论的是网络超时后怎样安全重试。**客户端没收到答复，服务端却可能已经建好了订单。**\n\n" +
  "## 一、下单请求经过哪些组件？（第 10 页）\n\n先分清本地处理和外部调用，再看哪一步可能超时。" +
  visual(map) + "图中虚线框内可以直接访问本地资源，框外两项操作要等待网络返回。\n\n" +
  "| 操作 | 调用方式 | 可能的结果 |\n| --- | --- | --- |\n| 保存订单 | SQL | 写入成功 |\n| 发起扣款 | HTTP | 响应超时 |\n\n" +
  "## 二、超时和失败有什么区别？（第 11 页）\n\n### 1. 请求已经送达\n\n" +
  "**书中例子（第 11 页）**　用户提交请求 A，服务端创建了订单 618。" + visual(exchange) +
  "注意返回的箭头。如果这条消息丢了，页面只能显示超时，无法据此判断订单是否存在。\n\n### 2. 怎么判断能不能重试？\n\n> 你点了一次提交，等了 5 秒，页面提示请求超时。要再点一次吗？\n\n我们用 100 次请求做个例子。" +
  visual(bars) + "那 10 次超时中，有些订单可能已经写入数据库。直接重试，就有可能重复下单。\n\n" +
  "## 三、如何避免订单重复？（第 12 页）\n\n### 1. 让重试沿用原编号\n\n给同一次下单分配一个固定编号，让服务端能认出这是同一个请求。这个编号就是**幂等键**。" +
  visual({ type:"steps", title:"从首次提交到重试", source:"示意", items:[
    {label:"首次提交",detail:"请求 A 创建了订单 618，响应在途中丢失。"},
    {label:"再次提交",detail:"服务端查到 A 已处理，返回原订单 618。"} ] }) +
  "如果重试时换了编号，服务端就会把它当成新订单。试想一下，用户真的想再买一份时，应该沿用旧编号吗？";
const chapterExample = "## 第 2 章 · 订单重试\n\n|小节|核心内容|实践场景|\n|---|---|---|\n|2.1 · 第 10 页|超时|查询订单状态|\n\n" +
  "例如，用户 A 一次下单成功，用户 B 因网络超时重试了 4 次。" +
  visual({ ...bars, title:"重试次数", unit:"次", items:[{ label:"用户 A", value:0 },{label:"用户 B",value:4}] }) +
  "**重试次数和订单数是两回事。** 使用同一个幂等键，两人最终都只会生成一笔订单。";
const malformed = visual({ ...bars, title:"无效百分比", items:[...bars.items,{label:"<svg onload=alert(1)>",value:101}] });
const mermaid = body => "\n\n```mermaid\n" + body + "\n```\n\n";
const concepts = {type:"concepts", title:"一次搜索里的两个动作", source:"示意", items:[
  {label:"规划", term:"Planning", meaning:"决定先查什么，以及在什么条件下停止。", example:"先查产品手册，找到适用版本的条款就停止。", contrast:"拿到一份搜索计划，还不能确定手册里有没有答案。"},
  {label:"执行", term:"Execution", meaning:"带着问题调用工具，读取结果，再决定下一步。", example:"检索工具返回旧版手册，助手请求补充新版。", contrast:"收到搜索结果，也要确认它适用于当前版本。"}
]};
const searchExample = "## 一、写好计划，就算查过了吗？（图 2）\n\n**先看交付物。** 一段写着「查产品手册」的文字告诉你接下来该做什么。要确认查过什么，还得看实际调用和返回记录。" +
  visual(concepts) + "## 二、什么时候可以停止搜索？\n\n**补充示例**　假设读者问的是新版产品的退换期限，并且只允许引用对应版本的手册。" +
  mermaid(`flowchart TD
    A["查找退换条款"] --> B{"版本匹配吗？"}
    B -->|是| C["引用条款并回答"]
    B -->|否| D["说明缺少对应版本"]
    D --> E["请读者补充新版手册"]`) +
  "假设两份手册都写了「7 天」。**只换版本**，判断就变了。新版能支持这次回答，旧版只能说明过去的规定。\n\n" +
  "## 三、怎样确认检索真的发生了？\n\n**补充示例**　看助手和工具之间传递了什么。" +
  mermaid(`sequenceDiagram
    participant U as 读者
    participant A as 助手
    participant T as 检索工具
    U->>A: 新版可以退换几天？
    A->>T: 查退换条款
    T-->>A: 只找到旧版条款
    A-->>U: 请补充新版手册`) +
  "第三条消息很关键。工具已经执行，但现有材料还不足以回答新版的退换期限。";
let finishFlow;
const flowReady = new Promise(resolve => { finishFlow = resolve; });
let finishChart;
const chartReady = new Promise(resolve => { finishChart = resolve; });
await page.routeWebSocket("**/api/v1/chat/ws*", socket => socket.onMessage(async raw => {
  const req = JSON.parse(String(raw));
  sent.push(req);
  const answer = sent.length === 1 ? pageExample : sent.length === 3 ? chapterExample : sent.length === 4 ? malformed + mermaid("flowchart TD\n A[") +
    mermaid('sequenceDiagram\n participant U as <b>HTML</b>') +
    visual({...concepts,items:concepts.items.map(item=>({...item,meaning:null}))}) :
    sent.length === 8 ? searchExample :
    sent.length === 7 ? visual(map) : sent.length === 5 ? "我想到了一个故事。一个钟表匠发现，城里所有的钟每天都会同时慢一秒。只有他修不好的那只怀表，永远准时。" : "测试讲解完成";
  const previous = sessions.findIndex(session => session.id === req.session_id);
  const history = previous < 0 ? [] : sessions.splice(previous,1)[0].messages;
  sessions.unshift({ id: req.session_id, title: "系统设计实践", updated_at: new Date().toISOString(), preferences: {}, project_id: req.code_project_id, messages: [
    ...history, { id: history.length+1, role: "user", content: req.message, created_at: new Date().toISOString(), metadata: { attachments: req.attachment_ids.map(id => attachments[Number(id)-1]) } }, { id: history.length+2, role: "assistant", created_at: new Date().toISOString(), content: answer }
  ] });
  for (const type of ["delivery_accepted","delivery_started","session_ready"]) socket.send(JSON.stringify({type,content:""}));
  const splitAt = sent.length === 8 ? answer.indexOf("flowchart TD") + 17 : answer.indexOf('"items"');
  if (splitAt > 0) socket.send(JSON.stringify({type:"content",content:answer.slice(0,splitAt)}));
  if (sent.length === 1) await chartReady;
  if (sent.length === 8) await flowReady;
  socket.send(JSON.stringify({type:"content",content:answer.slice(Math.max(0,splitAt))}));
  socket.send(JSON.stringify({type:"completed",content:""}));
}));
try {
  await page.goto(process.env.READING_TEST_URL ?? "http://127.0.0.1:3782/reading",{timeout:90000,waitUntil:"domcontentloaded"});
  const cards = page.getByRole("article");
  const checkShelf = async (width, columns, name) => {
    await page.setViewportSize({width,height:width < 500 ? 844 : 960});
    await cards.first().waitFor();
    await page.waitForTimeout(250);
    const layout = await cards.evaluateAll(elements => {
      const boxes = elements.map(el => el.getBoundingClientRect());
      return {
        columns:boxes.filter(box => box.top === boxes[0].top).length,
        fits:boxes.every(box=>box.left>=0 && box.right<=innerWidth) && elements.every(el=>el.scrollWidth<=el.clientWidth)
          && document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth
      };
    });
    assert.deepEqual(layout,{columns,fits:true},name);
    await screen(name);
  };
  await cards.nth(5).waitFor();
  assert.equal(await cards.count(),6);
  assert.equal(await cards.first().getAttribute("aria-label"),library[0].title);
  await cards.first().getByText("已读到第 81 / 392 页").waitFor();
  await checkShelf(1536,3,"recent-desktop");
  await button("公司书库").click();
  await cards.nth(9).waitFor();
  await checkShelf(1920,3,"company-wide");
  await checkShelf(1440,3,"company-desktop");
  await checkShelf(1280,3,"company-laptop");
  await checkShelf(900,2,"company-tablet");
  await checkShelf(320,1,"company-narrow");
  await checkShelf(390,1,"company-mobile");
  await cards.first().getByRole("button",{name:/查看书籍详情/}).click();
  const detailDialog = page.getByRole("dialog",{name:"书籍详情"});
  await detailDialog.getByText(library[0].title,{exact:true}).waitFor();
  assert.equal(await detailDialog.getByRole("link",{name:"继续阅读"}).getAttribute("href"),"/reading?book="+library[0].id);
  await screen("book-details");
  await button("关闭书籍详情").click();
  await button("更多类型").click();
  await button("其他").click();
  assert.equal(await cards.count(),1);
  await cards.first().getByRole("button",{name:/查看书籍详情/}).click();
  const details = page.getByRole("dialog",{name:"书籍详情"});
  await details.getByText(library[8].description,{exact:true}).waitFor();
  assert.ok(await details.evaluate(node => node.scrollWidth<=node.clientWidth && node.offsetHeight<=innerHeight));
  await page.keyboard.press("Escape");
  await details.waitFor({state:"hidden"});
  await button("继续阅读").click();
  await checkShelf(390,1,"recent-mobile");
  assert.equal(await page.getByRole("group",{name:"筛选类型"}).evaluate(el=>el.scrollLeft),0);
  await page.getByLabel("搜索书籍").fill("林夏");
  assert.equal(await cards.count(),1);
  await page.getByLabel("搜索书籍").fill("没有这本书");
  await button("清除筛选").click();
  assert.equal(await cards.count(),6);
  showLibrary = false;
  await page.setViewportSize({width:1440,height:900});
  await page.reload({waitUntil:"domcontentloaded"});
  await page.getByText("还没有阅读记录").waitFor();
  await button("公司书库").click();
  await page.getByLabel("搜索书籍").fill("幂等");
  await button("架构").click();
  await page.getByText("读者甲 导入").waitFor();
  await cards.first().getByText("392 页",{exact:true}).waitFor();
  await screen("shelf");
  await page.getByRole("link",{name:"开始阅读"}).click();
  await page.locator("[data-pdf-page][aria-current=page] canvas.react-pdf__Page__canvas").waitFor({timeout:50000});
  const jump = page.getByLabel("PDF 页码");
  const scroll = page.getByLabel("连续阅读书页");
  const mounted = scroll.locator("[data-pdf-page]");
  const goPage = async n => {
    await jump.fill(String(n)); await jump.press("Enter");
    await scroll.locator('[data-pdf-page="' + n + '"][aria-current=page] canvas').waitFor();
  };
  await goPage(35);
  await page.getByText("已保存至第 35 页").waitFor();
  assert.ok(await mounted.count() <= 6);
  assert.equal(await scroll.locator("[data-pdf-page='1']").count(),0);
  const currentSheet = n => scroll.locator('[data-pdf-page="' + n + '"]');
  const sheetHeight = await currentSheet(35).evaluate(el=>el.offsetHeight);
  await scroll.hover();
  await page.mouse.wheel(0,Math.round(sheetHeight*0.57));
  await page.waitForTimeout(300);
  const boundary = await scroll.evaluate(el=>el.getBoundingClientRect());
  const before = await currentSheet(35).boundingBox(), after = await currentSheet(36).boundingBox();
  assert.ok(before.y < boundary.top && after.y < boundary.bottom && after.y >= before.y + before.height);
  await screen("continuous");
  await page.mouse.wheel(0,Math.round(sheetHeight*0.45));
  await page.getByText("已保存至第 36 页").waitFor();
  await button("放大").click();
  await page.waitForTimeout(300);
  assert.equal(await jump.inputValue(),"36");
  await button("缩小").click();
  await button("截取本页").click();
  await button("移除 第36页.jpg").click();
  await button("上一页").click();
  await page.getByText("已保存至第 35 页").waitFor();
  await button("下一页").click();
  await page.getByText("已保存至第 36 页").waitFor();
  await scroll.evaluate(el => el.scrollTop = el.scrollHeight);
  await page.getByText("已保存至第 392 页").waitFor();
  assert.ok(await mounted.count() <= 6);
  await button("缩小").click();
  await button("缩小").click();
  await goPage(391);
  await page.getByText("已保存至第 391 页").waitFor();
  await page.getByTitle("适应宽度",{exact:true}).click();
  await goPage(10);
  await page.getByText("已保存至第 10 页").waitFor();
  await button("按页截取").click();
  await page.getByLabel("结束页").fill("20");
  await button("先截 10–19 页").click();
  await page.getByLabel("待发送截图").waitFor();
  assert.equal(images.length,11);
  assert.equal(await page.getByLabel("起始页").inputValue(),"20");
  await button("放大 第10页.jpg").waitFor();
  assert.equal(await button("阅读助手").getAttribute("aria-pressed"),"true");
  assert.equal(await page.getByLabel("讲解方式").inputValue(),"重点精读");
  await screen("range");
  assert.equal(await button("添加当前页截图").isDisabled(),true);
  await button("放大 第10页.jpg").click();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("dialog",{name:"查看图片：第11页.jpg"}).waitFor();
  await screen("gallery");
  await button("上一张截图").click();
  await page.getByRole("dialog",{name:"查看图片：第10页.jpg"}).waitFor();
  await page.keyboard.press("Escape");
  await button("发送阅读问题").click();
  await page.getByText("正在绘制图解…").waitFor();
  finishChart();
  await button("引用上轮").waitFor();
  assert.match(sent[0].message,/^【整理讲解】【重点精读】图1 第10页/);
  const chart = page.getByRole("figure", {name:bars.title});
  const steps = page.getByRole("figure", {name:"从首次提交到重试"});
  await steps.getByText("首次提交",{exact:true}).waitFor();
  await chart.getByText("70%").waitFor();
  assert.equal(await chart.locator("[aria-hidden=true] > div").first().evaluate(el => el.style.width),"70%");
  await page.waitForTimeout(400);
  const diagram = page.getByRole("figure",{name:map.title});
  const pair = page.getByRole("figure",{name:exchange.title});
  await diagram.getByText("物流平台").waitFor();
  await pair.getByText("订单 618",{exact:true}).waitFor();
  await page.getByRole("heading",{level:2,name:/^三、/}).waitFor();
  await page.getByRole("heading",{level:3,name:/^2\. /}).waitFor();
  await page.getByText("书中例子（第 11 页）",{exact:true}).waitFor();
  await page.getByRole("heading",{level:2,name:/^一、/}).evaluate(el => el.scrollIntoView({block:"start"}));
  await page.waitForTimeout(250);
  await screen("diagram");
  await page.getByRole("heading",{level:2,name:/^二、/}).evaluate(el => el.scrollIntoView({block:"start"}));
  await page.waitForTimeout(250);
  await screen("exchange");
  await chart.evaluate(el => el.scrollIntoView({block:"center"}));
  await page.waitForTimeout(250);
  await screen("visual");
  await steps.evaluate(el => el.scrollIntoView({block:"center"}));
  await page.waitForTimeout(250);
  await screen("steps");
  await page.reload({waitUntil:"domcontentloaded"});
  await chart.waitFor();
  await steps.waitFor();
  await diagram.waitFor();
  await pair.waitFor();
  await page.locator("[data-pdf-page][aria-current=page] canvas.react-pdf__Page__canvas").waitFor();
  await button("按页截取").click();
  await page.getByLabel("起始页").fill("20");
  await page.getByLabel("结束页").fill("20");
  assert.equal(sent[0].attachment_ids.length,10);
  assert.match(sent[0].message,/第10页.*第19页/);
  assert.equal(sent[0].codex_sandbox_mode,"read-only");
  assert.equal(sent[0].code_project_id, undefined);
  await button("加入聊天").click();
  await button("移除 第20页.jpg").click();
  await button("接着截第 20 页").waitFor();
  await button("框选").click();
  const box = await page.getByLabel("拖动框选书页").boundingBox();
  await page.mouse.move(box.x+10,box.y+10); await page.mouse.down();
  await page.mouse.move(box.x+box.width*0.8,box.y+box.height*0.36); await page.mouse.up();
  await button("加入聊天").click();
  await button("放大 第10页选区.jpg").waitFor();
  await page.locator('[aria-label="待发送截图"] img').evaluate(async image => { await image.decode(); if (image.naturalWidth <= image.naturalHeight) throw Error("Wrong crop"); });
  await button("引用上轮").click();
  page.once("dialog", async dialog => dialog.accept());
  await page.getByLabel("关联项目").selectOption("11");
  await page.waitForURL(/project=11/);
  await button("编程 Agent").click();
  assert.equal(await button("代码示例").getAttribute("aria-pressed"),"true");
  await button("修改代码").click();
  assert.match(await page.getByLabel("阅读问题",{exact:true}).inputValue(),/如何避免订单重复/);
  await page.getByLabel("阅读问题",{exact:true}).fill("为订单加幂等键");
  await button("发送并修改代码").click();
  await page.waitForURL(/session=read-/);
  await page.getByText("测试讲解完成",{exact:true}).first().waitFor();
  assert.match(sent[1].message,/^【修改代码】/);
  assert.equal(sent[1].code_project_id,11);
  assert.equal(sent[1].codex_sandbox_mode,"workspace-write");
  assert.equal(sent[1].attachment_ids.length,1);
  assert.notEqual(sent[1].session_id,sent[0].session_id);
  await screen("chat");
  assert.equal(await button("代码示例").getAttribute("aria-pressed"),"true");
  await button("修改代码").click();
  await button("普通聊天").click();
  await button("编程 Agent").click();
  assert.equal(await button("代码示例").getAttribute("aria-pressed"),"true");
  await button("阅读助手").click();
  await page.getByRole("link",{name:"书架", exact:true}).click();
  await page.getByRole("link",{name:"继续阅读"}).waitFor();
  await screen("single-recent");
  await page.getByRole("link",{name:"继续阅读"}).click();
  await page.locator("[data-pdf-page][aria-current=page] canvas.react-pdf__Page__canvas").waitFor();
  assert.equal(await jump.inputValue(),"10");
  await page.setViewportSize({width:390,height:820});
  await button("截取本页").click();
  await button("移除 第10页.jpg").waitFor();
  await screen("mobile");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.getByLabel("讲解方式").selectOption({label:"按章节举例"});
  await button("发送阅读问题").click();
  await page.getByRole("columnheader",{name:"实践场景"}).waitFor();
  assert.match(sent[2].message,/^【整理讲解】【按章节举例】/);
  assert.equal(sent[2].codex_sandbox_mode,"read-only");
  const mobileChart = page.getByRole("figure",{name:"重试次数"});
  await mobileChart.getByText("4次").waitFor();
  assert.deepEqual(await mobileChart.locator("[aria-hidden=true] > div").evaluateAll(els => els.map(el=>el.style.width)),["0%","100%"]);
  assert.ok(await mobileChart.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.waitForTimeout(400);
  await page.getByRole("heading",{name:"第 2 章 · 订单重试"}).evaluate(el => el.scrollIntoView({block:"start"}));
  await page.waitForTimeout(250);
  await screen("visual-mobile");
  await page.getByLabel("讲解方式").selectOption({label:"简明讲解"});
  await page.getByLabel("阅读问题",{exact:true}).fill("一句话解释");
  await button("发送阅读问题").click();
  await page.getByText("图解数据不完整，查看原文").first().click();
  await page.getByText("<svg onload=alert(1)>").waitFor();
  assert.equal(await page.locator("details svg[onload]").count(),0);
  await page.getByText("流程图未能绘制，查看原文").waitFor({timeout:90000});
  await page.getByText("交互时序图未能绘制，查看原文").waitFor();
  assert.equal(await page.getByText("图解数据不完整，查看原文").count(),2);
  assert.equal(await page.getByRole("figure",{name:concepts.title}).count(),0);
  assert.match(sent[3].message,/^【整理讲解】【简明讲解】/);
  await button("普通聊天").click();
  assert.equal(await page.getByLabel("关联项目").count(),0);
  assert.equal(await page.getByLabel("讲解方式").count(),0);
  await page.getByLabel("阅读问题",{exact:true}).fill("帮我构思一个故事");
  await page.getByText("图解数据不完整，查看原文").first().click();
  await button("发送阅读问题").click();
  await button("普通聊天").waitFor();
  await page.getByText(/【普通聊天】/).first().waitFor();
  assert.equal(sent[4].message,"【普通聊天】\n\n帮我构思一个故事");
  assert.equal(sent[4].codex_sandbox_mode,"read-only");
  await page.getByText("我想到了一个故事").waitFor();
  await screen("casual");
  await button("编程 Agent").click();
  await page.getByLabel("阅读问题",{exact:true}).fill("用代码验证之前的例子");
  await button("发送阅读问题").click();
  await page.getByText(/【代码示例】/).first().waitFor();
  assert.match(sent[5].message,/^【代码示例】/);
  assert.equal(sent[5].codex_sandbox_mode,"read-only");
  await button("阅读助手").click();
  await page.getByLabel("讲解方式").selectOption({label:"重点精读"});
  await page.getByText("讲解本页",{exact:true}).click();
  await page.getByText(/【重点精读】当前第10页/).first().waitFor();
  assert.match(sent[6].message,/^【整理讲解】【重点精读】当前第10页/);
  assert.equal(sent[6].attachment_ids.length,0);
  assert.equal(sent[6].session_id,sent[4].session_id);
  await diagram.getByText("库存模块").waitFor();
  assert.ok(await diagram.evaluate(el=>el.scrollWidth <= el.clientWidth));
  await diagram.evaluate(el=>el.scrollIntoView({block:"start"}));
  await page.waitForTimeout(300);
  await screen("diagram-mobile");
  await button("添加当前页截图").click();
  await button("移除 第10页.jpg").waitFor();
  const addScreenshot = (type, name, copies = 1) => page.getByLabel("阅读问题",{exact:true}).evaluate((target, data) => {
    const dt = new DataTransfer();
    const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
    for (let i = 0; i < data.copies; i++) dt.items.add(new File([bytes], data.name, {type:"image/jpeg"}));
    target.dispatchEvent(data.type === "paste" ? new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}) :
      new DragEvent("drop",{dataTransfer:dt,bubbles:true,cancelable:true}));
  },{type,name,copies,base64:images[0].toString("base64")});
  await addScreenshot("paste","clipboard.jpg");
  await button("移除 clipboard.jpg").waitFor();
  await addScreenshot("drop","drag.jpg");
  await button("移除 drag.jpg").waitFor();
  await addScreenshot("paste","extra.jpg",8);
  await page.getByText("每轮最多 10 张，还可添加 7 张。").waitFor();
  await button("移除 drag.jpg").click();
  await screen("mixed");
  await button("发送阅读问题").click();
  await page.getByText(/图2 外部截图/).first().waitFor();
  await page.getByText("正在绘制流程图…").waitFor();
  const card = page.getByRole("figure",{name:concepts.title});
  await card.getByText(concepts.items[0].contrast).waitFor();
  await card.getByText("执行",{exact:true}).click();
  await card.getByText(concepts.items[1].contrast).waitFor();
  finishFlow();
  const flow = page.getByRole("img",{name:"流程图",exact:true});
  const sequence = page.getByRole("img",{name:"交互时序图",exact:true});
  await flow.locator("svg").waitFor({timeout:90000});
  await sequence.locator("svg").waitFor({timeout:90000});
  assert.equal(await flow.locator("g.node").count(),5);
  assert.match(await flow.textContent(),/版本匹配/);
  assert.match(await sequence.textContent(),/只找到旧版条款/);
  assert.ok(await flow.evaluate(el=>el.scrollWidth <= el.clientWidth));
  const show = async (el,name) => {
    await el.evaluate(element=>element.scrollIntoView({block:"center"}));
    await page.waitForTimeout(350);
    await screen(name);
    if (name !== "flow-mobile") {
      const container = name === "concepts" ? el : el.locator("..");
      await container.screenshot({path:path.join(os.tmpdir(),"reading-" + name + "-detail.png")});
    }
  };
  await show(flow,"flow-mobile");
  await button("点击全屏查看流程图").press("Enter");
  const dialog = page.getByRole("dialog",{name:"流程图全屏预览"});
  await dialog.waitFor();
  const enlarged = dialog.locator('div[role="img"] svg');
  const startWidth = (await enlarged.boundingBox()).width;
  await button("放大图解").click();
  assert.ok((await enlarged.boundingBox()).width > startWidth);
  assert.equal(await button("重置图解比例").textContent(),"125%");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await page.setViewportSize({width:1440,height:1060});
  await page.reload({waitUntil:"domcontentloaded"});
  await flow.locator("svg").waitFor({timeout:60000});
  await sequence.locator("svg").waitFor();
  await card.getByText("执行",{exact:true}).click();
  await card.getByText(concepts.items[1].contrast).waitFor();
  await show(card,"concepts");
  await show(flow,"flow");
  await show(sequence,"sequence");
  await page.setViewportSize({width:390,height:844});
  assert.equal(sent[7].attachment_ids.length,2);
  assert.match(sent[7].message,/图1 第10页、图2 外部截图/);
  await button("查看会话").click();
  await sequence.locator("svg").waitFor();
  await button("查看书页").click();
  await page.getByRole("link",{name:"书架",exact:true}).click();
  await button("导入书籍").click();
  await page.getByText(/单个文件最大 300 MB/).waitFor();
  await screen("import-mobile");
  await page.setViewportSize({width:1280,height:800});
  await screen("import");
  const zone = page.getByRole("button", { name: /点击选择文件/ });
  await zone.evaluate(element => {
    const data = new DataTransfer();
    data.items.add(new File(["bad"],"not-a-book.txt"));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: data }));
  });
  await page.getByText("请选择 PDF 格式的文件。").waitFor();
  await zone.evaluate(element => {
    const data = new DataTransfer();
    data.items.add(new File(["%PDF-"],"拖入文件.pdf", {type:"application/pdf"}));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: data }));
  });
  assert.equal(await page.getByLabel("书名").inputValue(),"拖入文件");
  await page.locator('input[type=file]').setInputFiles({name:"新书.pdf",mimeType:"application/pdf",buffer:pdf});
  assert.equal(await page.getByLabel("书名").inputValue(),"新书");
  await page.locator("input[name=category]").fill("架构");
  await screen("import-selected");
  await button("导入并阅读").click();
  await page.waitForURL(/book=/);
  assert.deepEqual(errors,[]);
  console.log("PASS 3/2/1-column shelves, filters, book details, 392-page virtual scrolling, zoom, mixed sizes, numbered sections, concepts, streamed flows, sequences, diagram zoom, paste, drop, screenshot gallery, reading/chat/code modes, company library, resume, split 10+1, crop, reading visuals, history, invalid data, project transfer, mobile and import");
} catch (ex) {
  console.log(errors, (await page.locator("body").innerText()).slice(-700));
  await screen("failure"); throw ex;
} finally { await browser.close(); }
