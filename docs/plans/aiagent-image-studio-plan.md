# 坤伴 AiAgent · 图像工作台原型执行计划

[查看 V2 工作台设计](./aiagent-image-studio-v2.md) · [V1 交互样机](./aiagent-image-studio.html) · [GitHub 选型与源码证据](./aiagent-image-editor-research.md) · 基线 `955b5b52` 及本地工作区

> 本文保留首版样机和技术验证记录。新建对象、左右面板、项目会话、仓库目录选择与 Git 提交流程以 V2 为准。

## 先做一个能验收的闭环

**建议在研发工作台新增「图像设计」，沿用已绑定的 Git 项目。** 设计师从现有仓库打开一张活动图，手工调整图层或让 AI 提议修改；左边立即看到变化；需要精修时导出本地；确认后只把这张图及其依赖推到设计分支。第一版面向网页素材、海报、看板背景、产品截图标注。复杂修片、CMYK 印刷、任意 PSD 完整往返单独立项。

**技术选择有两个分岔。** 对这套「项目 + 图层 + 可审阅 AI 操作」优先试 [Fabric.js](https://github.com/fabricjs/fabric.js) 管对象交互，自有版本化 JSON 保存图层语义，复用 [ag-psd](https://github.com/Agamnentzar/ag-psd) 交付像素分层副本。若验收第一项是打开已有 PSD 用笔刷修图，优先实测 [Klecks 嵌入示例](https://github.com/bitbof/klecks/blob/main/examples/embed/example.html)。[photobaer](https://github.com/IT-BAER/photobaer) 最值得对照其 PSD 与 AI 的操作历史，但要先评估主程序许可和本地 MCP 的部署边界。

### 现在可以试什么

用浏览器打开同目录 HTML。项目、仓库、聊天提案和提交记录均为本机演示，页面不连业务服务。样机采用内联 SVG 验证布局与操作，不需要安装 Fabric。建议按下列步骤走一遍。

1. 左侧展开项目文件夹，选中海报。拖动画布上的标题或太阳，改底部属性。观察左侧「当前修改」缩略图，点「对比」拖动分割线。
2. 右侧点「预览方案」，确认后应用。再输入“标题改成 夏日来信”或“太阳右移 40”，检验撤销、重做和版本保护。这里是规则演示，正式版换成受约束的模型操作。
3. 用「导出」下载 PNG、JPEG、WebP、SVG 或工程 JSON。从本地重新打开工程 JSON 验证文字仍可编辑。下载 PSD 需要本仓库已安装的 `front/node_modules/ag-psd/dist/bundle.js`，本地修改后的位图可作为新图层放回。样机不能回读 PSD。
4. 「保存草稿」保存在本页内存，关闭前请下载工程。打开 Git 预览，检查目标分支与文件清单。演示完成只更新本页基线，**不会写入真实文件或推送**。正式工程用下文接口替换模拟部分。

### 样机验证记录

在本机 Edge 中用 1440 × 900 和 390 × 844 两种窗口测试了桌面三栏和移动抽屉。拖动、对比、提案预览与应用、撤销重做、跨文件导入和模拟推送均已跑通。手工编辑后，旧提案只能按当前稿重新生成。测试期间没有 HTTP 或 HTTPS 请求。

六种格式均已下载。PNG、JPEG、WebP、SVG 重新解码为 1200 × 800。工程 JSON 在另一画板重新导入后保留了修改过的中文标题。用 ag-psd 回读 PSD 得到天空背景、日轮、山林与湖面、版式与注记、主标题五个像素层。尚未用 Photoshop 实机验证，也未联调真实项目授权、模型或 Git。样机仅允许一个本地位图层，再次导入会替换该层，可撤销。

## 三栏交互约定

| 区域 | 常驻内容 | 关键操作及反馈 |
| --- | --- | --- |
| 顶部 | 已授权项目 → 已挂载仓库 → 当前分支与基线版本 | 保存草稿、导出本地、提交预览分开。换项目或分支有未保存修改时，提供保存、放弃、取消 |
| 左侧约 260 px | 按需展开的文件夹、文件状态、当前修改的图、按文件汇总的改动 | 选图后显示原图和当前稿缩略图；筛选已修改文件；外部更新的文件加提示。按仓库相对路径区分同名文件 |
| 中间自适应 | 多文件标签、可缩放画板、选区、工具条、图层和属性 | 选择、移动、文字、形状、图片、层次、锁定、隐藏、裁切、画笔、撤销与重做。对比时暂停编辑，分隔线两边采用同一缩放和位置 |
| 右侧约 340 px | 当前图和图层引用、AI 会话、提案中的动作及前后效果 | 输入“把选中的标题向上移 24 像素，颜色换成白色”。预览后整组应用或取消；撤销一次恢复整组。聊天本身不提交 Git |

桌面三栏间支持拖动调宽；小于 1100 px 先收起聊天，手机一次显示画板或侧边抽屉。首版桌面优先，移动端先支持查看、审批和导出。快捷键 Ctrl/Cmd+S 保存个人草稿，Ctrl/Cmd+Z 撤销，Shift+Ctrl/Cmd+Z 重做；输入法组字和文本编辑期间不抢键。

## 对照当前仓库，哪些能复用

| 现状与证据 | 决策 |
| --- | --- |
| [绑定入口](../../front/app/settings/code-repositories/manage/page.tsx) → [CodeProjectSettingsPage](../../front/components/code-repositories/CodeProjectSettingsPage.tsx) 调用 createCodeProject、createCodeRepository 等。项目对象已含 repositories，见 [类型](../../front/lib/code-repository-types.ts) 与 [API](../../front/lib/code-repository-api.ts) | 沿用 `/settings/code-repositories/manage`。新页建议 `/image-studio?project=…&repo=…`，使用 getCodeProjects、getProjectGitStatus 和现有凭据解析。没有项目或挂载时跳回旧入口，禁止新建第二套账号、根目录或绑定表。多仓库必须选定一个目标 |
| [PrototypeStudio](../../front/components/prototype-studio/PrototypeStudio.tsx) 已有项目下拉、可收缩右栏和内嵌 [KnowledgeChatHome](../../front/components/chat/KnowledgeChatHome.tsx) | 复用布局与消息展示，沿用 embeddedProjectId、embeddedProjectLocked 的绑定方式。新建专用会话，切换文件更新上下文。现有普通对话和原型 HTML 解析不能直接充当图层命令通道 |
| [CodeRepositoryAppService](../../backed/Services/CodeRepository/CodeRepositoryAppService.cs) 的 tree、file 委派给 [CodeRepositoryIndexService](../../backed/Services/CodeRepository/CodeRepositoryIndexService.cs)。BrowseTree 只列指定源码/工程扩展名，ReadFile 拒绝二进制及超过 1 MiB 的文件 | 复用导航和目录约束，新增图片专用列表、缩略图、受控 Blob 接口。保留源码索引和配置文本接口原有白名单。不能直接把图片放进 getCodeFile 或 writeConfiguredCodeFile |
| [现有 PSD](../prototype-psd-export.md) 由 [prototype-psd.ts](../../front/lib/prototype-psd.ts) 将 HTML 区域渲染成像素层，依赖已在 [package.json](../../front/package.json) 中 | 共用 ag-psd、导出进度和资源上限思路，新增「画布图层 → 独立像素缓冲」适配器。保留原型 HTML 导出，工作台无需对屏幕截图 |
| [权限入口](../../backed/Services/CodeRepository/CodeRepositoryAppService.cs) 检查项目可访问性及 CanCommitCode。[CodeRepositoryGitService](../../backed/Services/Git/CodeRepositoryGitService.cs) 解析仓库、凭据、状态与推送通知；[GitWorkspaceService.CommitAndPushAsync](../../backed/Services/Git/GitWorkspaceService.cs) 调用 `git add --all` | 复用身份、项目归属、凭据、作者、互斥锁及成功通知。**新建按清单提交服务**，旧推送不能直接绑定此按钮。参考 [已有隔离副本实现](../../backed/Services/Git/GitWorkspaceService.Maintenance.cs) 的思路，设计任务使用独立路径与分支，不改变养护任务协议 |

## 工程、成品和本地回改

示例为单个已挂载仓库。每次打开锁定 `projectId + repositoryId + sourceRef + baseCommit + path + sourceSha256`。源图首次编辑生成旁挂工程，原图默认锁定并保留。原素材按内容哈希去重，禁止将密码、绝对路径、临时 URL、聊天记录或大段 Base64 写入 Git 工程。只有用户选择的工程、必要素材和交付物进入提交清单。

```text
design/campaigns/summer.kbdesign.json      可编辑工程，含画板、图层 ID、文字、样式、资源引用
design/assets/<sha256>.png                导入或本地换回的原始素材，按需提交
public/campaigns/summer.webp              应用实际引用的成品，可选择覆盖或另存
```

| 交付格式 | 首版用途 | 再编辑与损失 |
| --- | --- | --- |
| 工程 JSON + 素材 ZIP | 首选本地备份与跨电脑继续编辑，包内有 schemaVersion、资源清单与校验值 | 重开恢复图层、文字、变换和层次。缺素材或缺字体明确提示，未知版本只读。样机 JSON 自带示例数据，正式版解包须限制路径和解压后体积 |
| PNG / JPEG / WebP | 透明图、照片、网站成品，可调尺寸和质量 | 导出为合成图。JPEG 先指定底色，WebP 检查 [实际 Blob 类型](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob)，编码失败不能改后缀冒充。回传可替换选中图片或新增像素层 |
| SVG | 图标、基础形状和文字 | 能保留的对象按矢量输出，复杂滤镜与位图明确标为栅格化。重新导入只接受清理过的白名单，禁脚本、外链和外部字体 |
| PSD | 给设计人员在 Photoshop 继续调整分层像素图 | 按 [锁定依赖](../../front/package-lock.json) 的 ag-psd 31.0.2，先限 RGB 8 位。交付像素层副本，文字/蒙版/效果保真度逐个验收，不承诺智能对象或可编辑文字。回读先做单独副本，遇到 CMYK、16 位、PSB 等保留原件并提示转换 |

**导出和推送互相独立。** 导出时冻结当前 revision，生成可下载文件，不改变仓库状态。设计师改完后主动选择“替换图层 / 作为新层 / 另存工程”，显示宽高、透明度、原哈希和目标图层。不得因文件同名覆盖服务器原件。浏览器下载后无法默认监听用户本机目录，外部软件保存后需显式导回。

## 数据和接口草案

以下是建议新增的契约，尚未上线。前端建议独立 `front/app/image-studio/page.tsx` 和 `front/components/image-studio/`；后端采用 `backed/Services/ImageStudio/`，沿用现有 HTTP 登录态和项目授权。首期不修改已绑定仓库的当前分支。

| 新接口，统一前缀 `/api/v1/image-studio` | 输入和返回 | 守卫条件 |
| --- | --- | --- |
| `POST /workspaces` | 传项目 ID、仓库 ID、所选分支，返回 workspaceId、baseCommit、能力列表 | 服务端复查当前用户、仓库归属及分支。由授权基线建立个人快照。共享目录的未提交改动不自动带入 |
| `GET /workspaces/{w}/tree`、`GET /workspaces/{w}/assets/{id}?variant=thumb\|original` | 仅相对目录和游标，返回受控资产 ID、尺寸、MIME、摘要、状态及缩略图或原图 Blob | 拒绝目录穿越、链接逃逸、非图片伪装、敏感目录、异常像素数。无权限不返回路径和缓存内容 |
| `PUT /workspaces/{w}/drafts/{doc}`、`POST /workspaces/{w}/assets` | JSON 图层操作或独立二进制素材，带预期版本与源文件哈希，返回新 revision 和变更清单 | 保存按用户隔离。写入临时文件校验后原子替换；冲突 409，保留两份供对比。不可把用户输入当物理路径 |
| `POST /workspaces/{w}/proposals` | 绑定 sessionId、docId、revision、selectionIds、提示词，返回提案和可预览的操作 | 由服务端提供已授权图层摘要；用户主动勾选才附缩略图且模型必须支持读图。限制会话工具，禁止 shell、任意文件写入、Git 操作 |
| `POST /workspaces/{w}/publish/preview` → `POST /workspaces/{w}/publish` | 明确勾选文件、说明、远端、分支，生成短时 previewId；确认后凭 previewId 和幂等键执行，返回 commitSha、分支与远端状态 | 预览与执行均重验权限、哈希、基线和分支。变动后必须重新预览。未经确认不得推送 |

### 实时改图与 AI 提案

- 一份文档只有一个状态源。画板、左栏缩略图、图层面板和导出都读同一 revision。拖动时只刷新本地画布，松手记一次历史，缩略图限频，停止操作后再合并保存。按用户、仓库、文档、版本缓存，切换项目取消上次请求，拒绝旧回包。
- 区分三个状态。**正在编辑**是当前本地画面，**草稿已保存**是个人副本，**已推送**必须有远端确认。图像差异提供原图/当前稿滑杆、并排、尺寸与大小变化。个人工作区收到外部文件事件时只传路径标识和版本，失联后按游标补取；上游分支变动显示“基线更新”，不覆盖未保存图层。
- AI 只提议强类型操作。示例中的数值均为画板坐标，客户端和服务端都检查 schema、图层归属、是否锁定、数值范围、颜色格式和操作数量。仅在完整返回且校验通过后预览。未确认不产生历史记录。用户改图后旧提案失效，不跨图应用或自动重放。

```json
{
  "documentId": "summer",
  "baseRevision": 12,
  "selectionIds": ["title"],
  "operations": [
    { "op": "moveBy", "layerId": "title", "dx": 0, "dy": -24 },
    { "op": "setFill", "layerId": "title", "color": "#FFFFFF" }
  ]
}
```

文字替换、对齐和透明度可先做。涂抹移除、扩图、抠图等需要单独的图像模型或像素工具，后续按“输入遮罩 → 生成候选图 → 新图层”接入。聊天模型是否能看图与是否能修复像素要分开验收。

### Git 写入规则

1. 复用绑定关系和服务端凭据，基于已核对的干净 commit 建专用副本，默认新分支 `design/<taskId>`。主工作区脏文件、已有暂存和未推送提交不会混入。允许查看项目者可按既有策略编辑个人副本和导出，提交与推送强制校验 `CanCommitCode`。新能力默认不放宽客户账号权限。
2. 服务端展开工程依赖，预览明示每个新增、修改、删除文件及目标路径、哈希、大小和图像对比。拒绝越出批准目录、超限或缺依赖的清单。项目已使用 LFS 时先检查 LFS 可用性及实际对象，禁止把指针当图片。PSD 默认只下载，进 Git 需单独选中。
3. 确认后锁定仓库与目标分支，复核远端基线。按字面路径暂存清单，用暂存差异与批准清单逐项比对，再生成提交。只向确认的远端显式推送该分支，参考 [Git push 的 refspec](https://git-scm.com/docs/git-push)。禁止强推和默认全仓暂存。推送后查询远端 SHA。
4. 推送失败保留本地 SHA，重试先查远端，不重复提交。分支前进、二进制冲突或权限撤回立即停止，允许另存分支或导出。回滚已推送内容用反向提交。演示环境用本地临时裸仓，任何测试都不触碰用户项目。

## 原型执行顺序与验收

建议先由 1 名前端、1 名后端并行完成两周左右的内部试用版；以下为估算，取决于真实素材和 PSD 保真要求。样机可用于确认交互，后续里程碑均待实施。

| 阶段 | 动手任务 | 过关证据 |
| --- | --- | --- |
| P0 · 1 天 | 确认三栏样机；用同一套含中文字体、透明图、嵌套组的素材试 Fabric.js 和 Klecks；记录依赖版本、许可与二次开发成本 | 两条路线各跑一遍“改字、位移、导出、重开”。若核心是原有 PSD 笔刷修图且 Fabric 需大量自研，切换 Klecks 试验，不并行维护两个生产引擎 |
| P1 · 2 天 | 复用旧项目选择，做授权快照、目录和缩略图、无仓库引导。前端同步搭建图层模型与编辑器适配层 | 两个同名文件分属不同仓库，切换无串图；未授权、跨项目资产 ID、目录穿越和链接逃逸均失败 |
| P2 · 2–3 天 | 画布移动缩放、文字、形状、图片层、撤销重做、草稿、实时缩略图、对比及本地导出回导 | 1920×1080、12 层样本上拖动不逐帧发网络；目标为停止拖动后 250 ms 内更新缩略图。刷新恢复草稿，JSON 重开仍能改字。抽验像素、透明度、尺寸和实际文件格式 |
| P3 · 2 天 | 右侧复用聊天外观，独立受限操作协议。绑定选区、提案预览、取消、确认和撤销 | AI 在错误版本、其他文件、锁定层、伪造操作、断线重放时都不能修改文档；一组命令一次撤销 |
| P4 · 2 天 | 预览清单、提交所选、单独推送、结果查询、冲突及失败恢复 | 临时仓预置无关文件和暂存内容。目标提交只含批准路径，主工作区与原索引保持不变。模拟远端抢先提交、断网重试、撤销权限，逐项记录 SHA |
| P5 · 1–2 天起 | 用真实设计软件检查 PSD，补齐大文件取消、字体回退、移动端审阅与失败提示 | RGB 8 位文件在 Photoshop 或兼容工具中移动独立层并导出，再回传成品。对不支持特性展示损失清单。无法验收时 PSD 保留实验标记 |

**建议试用验收脚本**：在旧项目管理中挂载一个临时设计仓库，打开其海报，AI 将标题上移 24 px，手动调整色彩，导出 WebP 与工程包，用本地软件修饰后作为新图层回导。仅勾选工程、必要素材与成品推送；另一台机器检出设计分支，核对图片视觉和工程重开，确认无关代码与原件没有变化。
