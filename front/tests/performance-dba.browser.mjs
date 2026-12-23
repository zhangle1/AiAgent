import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const require = process.env.GOAL_TEST_TOOLS
  ? createRequire(path.resolve(process.env.GOAL_TEST_TOOLS, "package.json"))
  : createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const base = process.env.PERFORMANCE_MONITOR_TEST_URL ?? "http://127.0.0.1:13782";
const origin = new URL(base).origin;
const errors = [];
const calls = [];
const sent = [];
const at = "2026-12-21T03:10:00Z";
const data = {
  at, warnings:{}, aiEnabled:true,
  advice:[{evidence:"Q17 · 均耗时上升 100%",action:"检查执行计划变化"}],
  queries:[{id:17,sql:"SELECT sku, quantity FROM warehouse WHERE sku = @sku",today:10,todayMs:20,yesterday:40,yesterdayMs:10,changePercent:100,plans:[
    {id:13,calls:10,last:at,averageMs:20,forced:false,operators:["Index Scan","Hash Match"]},
    {id:11,calls:40,last:"2026-12-20T05:40:00Z",averageMs:10,forced:true,operators:["Index Seek","Nested Loops"]}]}],
  slow:[{sql:"EXEC dbo.LoadSku @Id=3",kind:"rpc_completed",at,durationMs:5102,reads:987}],
  deadlocks:[{at,victims:[51],edges:[{waiter:51,owner:72,mode:"X",resource:"keylock"},{waiter:72,owner:51,mode:"S",resource:"pagelock"}]}],
  missing:[{table:"[dbo].[warehouse]",equality:"[sku]",range:"",include:"[quantity]",hits:32,impact:70,score:112}],
  duplicates:[{table:"[dbo].[zone]",first:"IX_1",second:"IX_2"}]
};

async function fixture(viewport, role) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("aiagent.frontend-onboarding.completed", "true"));
  await page.routeWebSocket("**/api/v1/chat/ws*",socket=>socket.onMessage(()=>sent.push("chat")));
  await page.route("**/api/**", async route => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method==="POST" && /^\/api\/v1\/chat\/(stream|send|goal)/.test(pathname)) sent.push(pathname);
    let json = [];
    if (pathname === "/api/v1/auth/status") json = { authenticated: true, user_id: role, username: role, role, is_admin: role === "admin" };
    else if (pathname === "/api/v1/work-canvases") json = { canvases: [] };
    else if (pathname.endsWith("/task-center/list")) json = { summary: { total: 0, queued: 0, processing: 0, completed: 0, failed: 0, cancelled: 0 }, tasks: [] };
    else if (pathname.endsWith("/settings/ui")) json = { language: "zh-CN", theme: "light" };
    else if (pathname.endsWith("/settings")) json = { ui: { language: "zh-CN", theme: "light", preferred_agent: "codex" } };
    else if (pathname.endsWith("/sessions/list")) json = { sessions: [] };
    else if (pathname.endsWith("/sessions/sidebar-preference")) json = { project_sort_mode: "recent" };
    else if (pathname.endsWith("/sessions/project-preferences")) json = { preferences: [] };
    else if (pathname.endsWith("/agent-providers/environments")) json = [{ id: "codex", name: "Codex", installed: true, chat_supported: true }];
    else if (pathname.endsWith("/codex-model-policy")) json = {
      models: [{ id: "fixture", name: "Fixture Codex", is_builtin: true, image_input: "none", reasoning_efforts: [] }],
      allowed_model_ids: ["fixture"], default_model_id: "fixture", allow_chat_model_override: true, profile_models: [],
    };
    else if (pathname.endsWith("/image-ocr-policy")) json = { enabled: false };
    else if (pathname.endsWith("/code-repositories/projects")) json = [
      { id: 7, name: "fixture", display_name: "项目甲" },
      { id: 8, name: "other", display_name: "项目乙" },
    ];
    else if(pathname.endsWith("/performance-monitor/profile")) json={login:role,role,seconds:5,provider:"SQLite"};
    else if(pathname.endsWith("/performance-monitor/branding")) json={name:"观脉"};
    else if(pathname.endsWith("/performance-monitor/targets")) json=[
      {id:"db",name:"车间数据库",engine:"SQL Server",projectId:7,databases:["生产库","归档库"]},
      {id:"stop",name:"已暂停",engine:"SQL Server",projectId:7,databases:["示例"],paused:true},
      {id:"ora",name:"其他引擎",engine:"Oracle",projectId:8}
    ];
    else if(pathname.endsWith("/performance-monitor/diagnostics/dba")){
      const input = route.request().postDataJSON();
      calls.push(input);
      json = input.database==="生产库" ? {...data,answer:input.analyze?"Q17 建议复核扫描成本":null}
        : {...data,warnings:{slow:"未配置慢调用",queries:"Query Store 未启用"},setupSql:role==="admin"?"CREATE EVENT SESSION [test]":null,queries:[],slow:[],advice:[]};
    }
    return route.fulfill({json});
  });
  return page;
}

try {
  for(const role of ["admin","user"]){
    const width=role==="admin"?1440:390;
    const page=await fixture({width,height:900},role);
    page.setDefaultTimeout(12500);
    const button=name=>page.getByRole("button",{name}).first();
    const db=page.getByLabel("诊断数据库");
    const target=page.getByLabel("诊断实例");
    const shot=async title=>process.env.DBA_ARTIFACTS && page.screenshot({path:path.join(process.env.DBA_ARTIFACTS,title+"-"+role+".png")});
    const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector(".performance-monitor main").scrollWidth<=document.querySelector(".performance-monitor main").clientWidth+1));
    const n=calls.length;
    await page.goto(origin+"/performance-monitor?view=dba",{timeout:60000,waitUntil:"domcontentloaded"});
    await button("开始诊断").waitFor();
    assert.equal(calls.length,n);
    assert.equal(await target.locator("option").count(),2);
    await button("开始诊断").click();
    await button(/Q17 ·/).click();
    assert.deepEqual(calls.at(-1),{targetId:"db",database:"生产库",analyze:false});
    await page.getByText("Index Seek",{exact:true}).waitFor();
    await checkWidth();
    await shot("plans");
    await button(/^死锁关系/).click();
    await page.getByText("SPID 51 · 受害者").first().waitFor();
    assert.equal(await page.getByLabel("等待",{exact:true}).count(),2);
    await checkWidth();
    await shot("locks");
    await button(/^慢 SQL/).click();
    await page.getByText(/^S1 ·/).click();
    await page.getByText("EXEC dbo.LoadSku",{exact:false}).waitFor();
    await button(/^索引分析/).click();
    await page.getByText(/^M1 ·/).click();
    await page.getByText("IX_2",{exact:true}).waitFor();
    await page.getByText(/等值列.*sku/).waitFor();
    await button(/^诊断摘要/).click();
    await button("预览 Markdown").click();
    const draft=await page.getByLabel("Markdown 原文").inputValue();
    assert.match(draft,/Q17 .*20 ms/);
    assert.match(draft,/S1 .*5,102 ms/);
    assert.doesNotMatch(draft,/warehouse|EXEC dbo|Index Scan|生产库|IX_1|车间数据库/);
    await page.getByRole("dialog").getByRole("button",{name:"关闭"}).click();
    if(role==="admin"){
      await button("生成 AI 诊断").click();
      await page.getByText("Q17 建议复核扫描成本").waitFor();
      assert.equal(calls.at(-1).analyze,true);
    } else assert.equal(await button("生成 AI 诊断").count(),0);
    await db.selectOption("归档库");
    assert.equal(await button(/Q17 ·/).count(),0);
    await button("开始诊断").click();
    await button(/未配置慢调用/).click();
    assert.equal(await page.getByText("查看 DBA 启用脚本").count(),role==="admin"?1:0);
    await target.selectOption("stop");
    await page.getByText(/实例已暂停，恢复采集/).waitFor();
    assert.ok(await button("开始诊断").isDisabled());
    await page.getByLabel("筛选项目").selectOption("8");
    await page.getByText(/没有可诊断的 SQL Server 实例/).waitFor();
    if (role==="admin") {
      await page.getByLabel("筛选项目").selectOption("7");
      await target.selectOption("db");
      await button("开始诊断").click();
      await button("带 Markdown 到聊天").click();
      await page.waitForURL("**/chat?*performance_report=*");
      const composer=page.locator('[contenteditable="true"]:visible').first();
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('[contenteditable="true"]')).some(el=>el.textContent?.includes("SQL Server 脱敏性能证据")));
      const text = await composer.innerText();
      assert.match(text,/Q17/);
      assert.doesNotMatch(text,/warehouse|EXEC dbo|Index Scan|生产库|IX_1|车间数据库/);
      assert.deepEqual(sent,[]);
    }
    await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log("PASS DBA desktop/mobile, project scope, slow calls, plan comparison, deadlocks, indexes, AI, database switch and pause");
} finally {await browser.close();}
