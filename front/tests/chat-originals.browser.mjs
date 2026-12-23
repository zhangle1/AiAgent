// Isolated chat shell. When the HTTP fixture is running, all file uploads and previews hit real Kestrel.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
const require = createRequire(process.env.GOAL_TEST_TOOLS ? path.resolve(process.env.GOAL_TEST_TOOLS, "package.json") : import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: {width: 1540, height: 950} });
const api = process.env.CHAT_TEST_FILE_SERVER;
if (api) assert.match(api, /^http:\/\/127\.0\.0\.1:\d+\/?$/);
const artifacts = process.env.CHAT_TEST_ARTIFACTS;
if (artifacts) await mkdir(artifacts, {recursive:true});
const screen = name => artifacts && page.screenshot({path: path.join(artifacts, name+".png")});
const errors = [], sent = [], stored = [], requests = [];
const book = new ExcelJS.Workbook();
const inventory = book.addWorksheet("仓库明细");
const rows = [["物料编号", "名称", "仓库", "可用库存", "单位", "备注"]];
for (let i = 1; i <= 124; i++) rows.push(["MAT-"+String(i).padStart(4,"0"),["导轨","连接器","铜线","散热器"][i%4],"上海 "+(i%4+1)+" 号库",String(217+i),"件",""]);
inventory.addRows(rows);
inventory.getCell("AI1").value = "末列校验";
book.addWorksheet("说明").addRow(["中文正常", "适用范围"]);
const zip = new JSZip();
if (api) zip.file("padding.dat", Buffer.alloc(21 * 1024 * 1024), { compression: "STORE" });
zip.file("note.txt","fixture");
const corrupt = new JSZip();
corrupt.file("[Content_Types].xml", "");
corrupt.file("xl/workbook.xml", "bad xml");
const sample = [
  {name:"仓库库存.xlsx", buffer: Buffer.from(await book.xlsx.writeBuffer())},
  {name:"对照资料.zip", buffer:await zip.generateAsync({type:"nodebuffer"})},
  {name:"无法预览.xlsx", buffer:await corrupt.generateAsync({type:"nodebuffer"})}
].map(f=>({...f,mimeType:"application/octet-stream"}));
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
  else if (name.endsWith("/sessions/workbook-fixture"))
    body = {id:"workbook-fixture",title:"库存分析",project_id:11,preferences:{agent:"codex",codex_model_id:"fixture"},
      messages:stored.length ? [{id:1,role:"user",content:"请核对库存和压缩包",created_at:new Date().toISOString(),metadata:{document_attachments:stored}}] : []};
  else if (name.endsWith("/uploads/mine")) body = stored.map(item=>({...item,session_id:"workbook-fixture",created_at:new Date().toISOString()}));
  else if (name.endsWith("/attachments/files") && route.request().method()==="POST") {
    const index=stored.length;
    if (api) {
      const response=await route.fetch({url:new URL(name,api).href});
      assert.equal(response.status(),200);
      body=await response.json();
    } else body={id:"doc-"+index,file_name:sample[index].name,kind:"document",extraction_status:"ready"};
    stored.push(body);
  } else if (name.endsWith("/workbook")) {
    requests.push(url);
    if (api) return route.fulfill({response:await route.fetch({url:new URL(name+url.search,api).href})});
    if (name.includes("doc-2")) return route.fulfill({status:422,json:{message:"无法预览此工作簿，仍可将原文件交给 Codex 分析。"}});
    const sheet=Number(url.searchParams.get("sheet")),row=Number(url.searchParams.get("row")),column=Number(url.searchParams.get("column"));
    body={sheet,row,column,sheets:["仓库明细","说明"],rowCount:sheet?1:125,columnCount:sheet?2:35,pageRows:100,pageColumns:32,
      rows:sheet?[["中文正常","适用范围"]]:column?[["","","末列校验"]]:rows.slice(row,row+100)};
  } else if (name.endsWith("/extraction")) errors.push("unexpected synchronous extraction");
  await route.fulfill({json:body});
});
await page.routeWebSocket("**/api/v1/chat/ws*",socket=>socket.onMessage(raw=>{
  const request=JSON.parse(String(raw));
  sent.push(request);
  for(const type of ["delivery_accepted","delivery_started","done","completed"])
    socket.send(JSON.stringify({type,content:type==="done"?"原件已接收":""}));
}));
const url="http://127.0.0.1:3782/chat?project=11&session=workbook-fixture";
const editor=page.locator('[contenteditable="true"]:visible').first();
const btn=name=>page.getByRole("button",{name}).first();
const text=value=>page.getByText(value,{exact:true}).first().waitFor();
page.setDefaultTimeout(20000);
try {
  await page.goto(url,{timeout:120000});
  await editor.waitFor({timeout:80000});
  await page.locator('input[type=file][accept*=".xlsx"][accept*=".zip"]').first().setInputFiles(sample);
  await btn(/无法预览.xlsx/).waitFor({timeout:60000});
  if (api) assert(stored[1].size_bytes > 20 * 1024 * 1024);
  await btn(/仓库库存.xlsx/).click();
  await text("MAT-0001");
  await btn("下一页").click();
  await text("MAT-0100");
  await btn("上一页").click();
  await text("MAT-0001");
  await btn("下一组列").click();
  await text("末列校验");
  await page.getByLabel("工作表",{exact:true}).selectOption("1");
  await text("中文正常");
  await btn(/无法预览.xlsx/).click();
  await page.getByText(/仍可将原文件/).waitFor();
  await editor.fill("请核对库存和压缩包");
  await editor.press("Enter");
  for(let i=0;i<100 && !sent.some(s=>s.document_attachment_ids?.length);i++) await page.waitForTimeout(50);
  const command=sent.find(s=>s.document_attachment_ids?.length);
  assert.deepEqual(command?.document_attachment_ids,stored.map(f=>f.id));
  assert(!JSON.stringify(command).includes("uploaded_originals"));
  await page.goto(url,{timeout:90000});
  await btn(/仓库库存.xlsx/).click();
  await text("MAT-0001");
  assert.equal(requests.at(-1).searchParams.get("session_id"),"workbook-fixture");
  assert.equal(await page.getByRole("link",{name:"下载原件"}).count(),3);
  await screen("workbook-history");
  assert.deepEqual(errors,[]);
  console.log("Workbook upload, ZIP, session attachment IDs, history, paging, sheets, parse failure recovery OK",api?"(Kestrel)":"(fixture)");
} catch(e) { await screen("debug"); console.log(errors,stored.map(f=>f.file_name)); throw e; }
finally { await browser.close(); }
