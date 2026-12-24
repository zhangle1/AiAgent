# AiAgent 开发与 Agent 协作说明

SQL Server 诊断由 `POST /api/v1/performance-monitor/diagnostics/dba` 按需运行。仅查询已保存实例的单个授权数据库。通过 Storage 登记在途诊断，暂停、移除、修改实例时取消。不得在监测连接中自动创建或控制 XE、开启 Query Store 或执行索引变更。仅管理员可查看 XE 安装脚本和请求独立模型。模型、聊天草稿使用脱敏编号和指标，禁发 SQL、库表名、原始 XML 和连接。见[接入及验收](docs/performance-monitor.md#sql-server-诊断)。

性能监测直接运行于 AiAgent，见 [功能和部署](docs/performance-monitor.md)。SQL 采集与监测主库独立于平台数据库。实例绑定 AiAgent 项目，读取、诊断、回放及导出重验项目权限。未分配的旧实例对员工可见。暂停需持久化并取消在途采样，不能自动恢复。SQL Server 活动会话和近期已完成的缓存 SQL 分开存储及展示，缓存语句不能计入活动、阻塞和长请求。SQL Server 按勾选数据库参数化过滤，采集连接强制加密，TrustServerCertificate 默认关闭，按实例保存，变更时须重输密码。所有查询和导出复用 AiAgent 员工账号，配置和日志导入仅管理员，客户角色不可访问。探针只凭独立密钥写入样本。Markdown 交接限定于当前已登录前端会话与新聊天编号，只有显式发送才调用聊天模型。验证使用隔离主库和合成 SQL。

图像设计入口为 `/image-studio`，见 [工作台说明与验证](docs/image-studio.md)。画布、缩略图与导出共用工程模型，AI 仅预览类型受限的操作，按文档与版本确认。仓库操作按项目、用户、仓库重验权限，设计交付只提交选中路径，保留原索引与工作区。测试使用临时裸仓和受控模型事件。

修改 Web Bot 模板、房间投递、群成员与默认回复、记忆或巡视时，先读 [网页 Bot 执行流程与隔离测试](docs/web-bots.md)。个人 Bot 按本人和项目隔离。团队群由群主邀请同项目联系人，消息、进度、图片按项目权限和最新加入边界授权。共享群不读取个人长期记忆、日志和私人任务。普通会话分享、Git 导出及个人记忆不得读取 Bot 记录。群消息先按发送者查重复编号，再核对群版本和收件人。

修改系统健康度权限、投递指标或 Worker 调度和关停时，先读 [系统健康度](docs/admin-health.md) 的统计口径和生命周期约束。

聊天项目选择统一经 `KnowledgeChatHome.changeProject`：已有 session 更换或解除项目须确认后导航到带唯一 new 参数的新聊天，不能原地修改旧会话项目。空白聊天直接选择；桌面和移动端共用此逻辑。

项目聊天由 `ChatTimeline` 按消息 ID 分页和测量动态高度，首屏及翻页最多 50 条，流式增量同步保留 `after_message_id` 语义。按 ID 合并历史时保留阅读锚点和本地未完成消息。画布、图像工作台等未传分页参数的调用仍可读取完整会话。详见 [聊天消息与历史分页](docs/chat-message-delivery.md)。

聊天会话导航由 `ChatMessageNavigation.tsx` 中的 `QuestionRail` 在聊天记录左侧渲染，每条用户提问对应一个刻度。窗口最多显示 8 个等距刻度，可独立滚动，当前提问越过窗口边缘时自动跟随。定位与高亮限定在聊天滚动容器，使用消息 ID 匹配，不改变发送、重试和会话恢复协议。预览按普通文本渲染，支持键盘聚焦、Esc 关闭及减少动画偏好。

聊天回复卡片固定按 `Asia/Shanghai` 显示时间。历史消息的 `created_at` 无时区后缀时按数据库存储的 UTC 解析，有后缀时按原偏移解析。

反馈工单入口在侧栏左下角。登录用户可见公开标题、分类、状态和提交时间；正文、附件、提交人及处理说明只向提交者和超级管理员返回。处理权限要求初始管理员账号及管理员角色，更新按版本校验。附件按工单归属校验，图片可预览，其他格式只下载。见 `docs/feedback-tickets.md`。

聊天「+ → 绘图」从浏览器画板导出 PNG，通过已登录绘图上传接口立即保存到本人资料库，并加入当前聊天草稿。切换项目或会话关闭画板、取消旧请求并丢弃迟到响应。发送沿用图片权限和附件数限制；会话历史保存本人绘图引用，资料库只列一个原图条目。见 `docs/chat-library.md`。

聊天「+ → 协作」显示 Git 署名、仓库和北京时间的提交时间轴，默认涵盖含当天在内的最近 14 天。`history_only` 只读取已提交的本地 HEAD，批量读取首父差异统计并固定快照。筛选在当前快照内完成，按提交勾选。显式插入时保留草稿，写入仓库、SHA、署名、时间、提交说明和有界路径摘要。链接查阅沿用快照及项目权限，切换项目或会话时取消旧请求并丢弃迟到结果。契约见 `docs/chat-collaboration.md`。

用户明确要求 SSH 远程访问、部署或探测时，先读 `docs/codex-remote-access-policy.md`，核对 Codex 实际执行位置、SSH 认证及任务范围。策略文本不赋予网络或执行权限；以真实 SSH 和 HTTP 探测报告结果，不将人工终端或客户端在线视为模型已可远程执行。

协作提交详情的个人检查点按用户、项目、仓库与完整 SHA 持久化会话 ID。读写重查快照及本人会话归属；交付校验按完整 SHA 与仓库匹配，任务名称限本人。会话正文不进入 Git。见 `docs/chat-collaboration.md`。

资料库图片放大使用原生模态 dialog，沿用本人附件内容接口，不引入外部图片地址；保持键盘关闭、焦点恢复与会话卸载关闭。客户本体 Agent 面板原型保留于 `design/customer-ontology/agent-workbench.md` 与同名 HTML，首轮实际工作台范围见 `design/customer-ontology/phase-1.md`，采用聊天、节点画布和检查器并列布局；对象关系与工具链执行图分别表达业务语义与执行依赖。不将模拟测试、工具运行或发布描述为已实现服务能力。

聊天 ZIP 下载支持项目根目录与关联代码库内受控路径；根目录内部标识 `__project_root__`，页面内通过 Blob 保存，见 `docs/chat-project-zip-download.md`。

普通 Web 投递由 ChatDeliveryWorker 持有执行，SSE／WebSocket 连接只订阅。两入口通过 Chat/Orchestration 模块的 ChatDispatcher 分派，由 ChatTurnExecutor 执行，模型输出先追加命令事件再送达。恢复按本人会话和原命令只读订阅；停止以服务端终态确认。宿主重启沿用未决对账规则。见 `docs/chat-codex-background-delivery.md`。

消息连续投递由 `ChatDeliveryService` 在两种流入口统一准入，先保存待执行请求，再进入原命令去重与执行；停止／失败挂起后续项。Codex 原生追加使用匹配当前轮次的 `turn/steer`，确认不等于整轮完成；追加附件复用普通消息的所有权、模型图片权限和正文提取，先保存历史，再提交同一轮次的文本和原图；服务端绑定复用排队会话，目标模式独立。修改前读 `docs/chat-message-delivery.md`。

普通聊天命令去重必须在 HTTP／WebSocket 入口、用户消息持久化之前统一登记；同编号内容变化拒绝，恢复只读命令事件，不重调模型、工具、历史和用量。目标模式继续使用独立协议。新增展示事件先持久化再发送，只有历史保存后的 completed 确认成功。实现与验证见 `docs/chat-command-recovery.md`。

聊天知识目录 Scope 支持可选资源文件夹或原始文件；目录包含后代文件，文件按完整 URI 精确匹配。父子勾选及半选只在前端草稿内计算，确认后发送最上层已选范围；不把解析章节伪装为章节级检索。`knowledge_scope_uris` 为空时必须保留原有聊天、检索和 Codex CLI 流程；Codex 普通发送与原生追加按服务端可见树和最新解析清单投递本轮可读章节目录，目录保留至轮次结束；非 Codex 知识检索按可见资源树过滤文档。Scope 不能改变代码工作区、Codex 参数、工具权限或补丁/测试流程。契约见 `docs/knowledge-chat-scope.md`。

Codex 章节引用使用资料库 URI 与解析版本。本轮暂存索引只包含通过权限和哈希校验的已选章节。历史临时引用按资料树的文档 ID 和完整相对路径恢复，预览、下载和另存均使用资料库授权接口。

知识章节在聊天右侧的「资料库章节」页签预览，复用项目 Markdown 与知识工作区的排版组件。另存只读取同一解析版本中正文实际引用的已授权 PNG，将图片嵌入 Markdown 后走现有资料库上传接口。目标可选本人、项目和共享原始资料目录。知识工作区对超过 2 MiB 的 Markdown 副本从授权文件接口读取原文。

阅读工作台入口为 `/reading`，实现与验证见 [docs/reading.md](docs/reading.md)。公司 PDF 按不可变书籍 ID 发布，个人进度按登录用户和书籍版本校验。Bookshelf 在现有列表内分范围搜索、按类型筛选，卡片和详情共用阅读链接，优先恢复本书最近会话。阅读会话 ID 使用 `read-{32 位书籍 ID}-{24 位随机串}`，与普通聊天分开查询。阅读截图沿用本人附件授权，仅阅读会话允许 10 张。阅读举例使用服务端嵌入的 `ReadingSkills/visual-explainer-v1`，仅阅读助手消息解析 `reading-visual`，保持与普通聊天技能目录隔离。PDF 使用 `usePdfWindow` 按页面实际比例虚拟滚动，当前页统一驱动进度和截图。重点精读优先解释书中例子，分级标题和图解遵循阅读 Skill，diagram 和 concepts 只接收有界纯文本。阅读中的 Mermaid 流程图和时序图沿用 strict，等围栏闭合再渲染，失败保留可展开原文。图解要区分规则、执行证据和补充示意。重点精读以截图为主，ReadingContext 只补本人当前会话的讲解节选及同书少量页文，禁止注入其他会话、个人记忆或整本 PDF。阅读会话中的「普通聊天」即使关联项目也使用单独的只读工作目录及原生上下文，跳过项目索引、阅读资料和技能。无项目时使用独立只读工作目录，禁用 shell。仅明确选择「修改代码」且有项目授权的写入请求使用 workspace-write。不得复用 full-access、自动分享或把 PDF 导入知识库。

## 项目边界

修改工作画布的 Lead 分派、区域任务文件或实时会话时，先读 `docs/work-canvas-node-orchestration.md`。Lead 分工与重试使用独立会话，团队批准时冻结项目、任务、区域权限与执行顺序。区域文件以运行、区域和任务为归属，实时读取核对当前尝试与权限，追加限本人任务。会话复用已登记命令的只读恢复协议，按保存的消息 ID 合并回复。

协同运行回执、投影和动态事件在同一事务提交。事件序号更新本人画布行获得提交顺序，增量读取按画布及 `after` 游标重放。事件保存状态、节点和尝试等摘要，聊天正文仍在授权会话内查看。

工作画布可以将 DeepSeek Harness 与 Codex 编入同项目协同运行。DeepSeek Harness 走聊天队列，服务端以画布命令编号限定只读模式、使用独立的协同会话标识和进程，模型固定为管理员配置。派单及领取复查项目；能力检查仅返回公开状态。CodeBuddy 协议当前不可派单。

画布 Codex 隔离写入由用户选择登记仓库并批准。服务端独立克隆已提交基线，在 `ai_work_canvas_workspace` 按尝试绑定本人会话、项目、仓库及请求指纹。运行时重查权限与尝试，失败即拒绝写入。差异按实际文件快照回读，只允许当前授权用户预览。协同任务的活动轮由画布运行控制。

AiAgent 是前后端分离的内网 AI 工作台。

```text
front (Next.js) → /api rewrite → backed (.NET 9 API)
                              ├─ Settings
                              ├─ GitAccount / CodeRepository
                              ├─ Knowledge / RAG
                              ├─ Chat / Agentic tools
                              └─ DashboardApp
```

- 后端目录：`backed/`
- 前端目录：`front/`
- KunBuddy 桌面客户端：`client/`，开发及插件约定先读 `client/AGENTS.md`；身份隔离、更新源和移植验收见 `client/docs/kunbuddy-migration.md`。该目录归属 AiAgent Git，不创建独立仓库。
- 看板模板：`dashboard-templates/`
- 架构与实施文档：`docs/`
- 阶段规格与开发交接：`handoff/`

## 必须遵守的规则

1. 不读取、输出、提交或覆盖真实密钥、Token、数据库连接串和用户本地数据。
2. `backed/appsettings.json`、`backed/data/`、`front/.env*`、`node_modules`、`bin`、`obj`、`.next` 是本地内容，不提交。
3. 新增后端 API 时同步更新 DTO、前端 API 客户端和 TypeScript 类型。
4. 保留现有文件编码；涉及中文字符串或旧文件时先检查 BOM/编码，再做最小编辑。
5. Controller/Dynamic API 只承载 HTTP 协议；业务、路径校验、文件读写和外部进程控制放在 Service。
6. 前端组件不散落直接 `fetch`；接口封装在 `front/lib/*-api.ts`，类型放在 `front/lib/*-types.ts`。

## 后端约定

- 修改团队知识 Git 导出、会话发布或项目目录时读 `docs/knowledge-team-git-implementation.md`：`KnowledgeGitMenu` 展开后由 `KnowledgeGitSync` 全量刷新共享投影及本人会话并显示真实 Git 变更数；目录仅浏览。强推前重新刷新快照，固定 force=true 和自动说明；网页固定传 include_own_sessions=true，后端按当前身份取本人原始会话并同步新增／更新／删除；其他所有者已发布副本保持，记忆和产物排除。会话导出按用户／项目名-ID 分组；平台关联按所有者查询 AiChatSession 并复用 SessionIdentity，缺省未分配项目。旧平铺副本须经路径与哈希验证迁移，保留未选字节及 manifest 项目快照。旧显式选择 API 保持兼容。配置在设置页；后端沿用 `PushTeamAsync` 的身份、范围、快照和远端 SHA lease 校验。项目使用稳定 ID URI 并按当前身份筛选。

- 聊天目标模式仅在显式 `goal` 请求中启用，旧普通请求保持临时 thread；新投递协议按服务端绑定复用 thread，取消语义见 `docs/chat-message-delivery.md`。原生 Codex 独占续跑调度，禁止另加 `turn/start` 循环；等待终态目标及活动轮结束后再返回。目标和绑定保存在会话独立可空 `GoalJson` 字段，当前只支持单 API 实例；恢复校验用户、会话、项目、工作区、模型与权限快照和单调版本。断线／暂停先 interrupt，超时回收 worker，保存部分回答；目标请求禁止通用自动／手动重发，必须读取状态后显式继续。目标 worker 用完丢弃，避免旧订阅进入普通聊天。见 `docs/chat-goal-mode.md`。

- 修改数据库启动初始化或排查启动耗时时先读 `docs/backend-startup-diagnostics.md`。保留表／补列／索引／种子数据顺序及失败即终止，按阶段记录无敏感内容的耗时。SQL Server 重启须同时核对构建和实际数据库目录指纹，首次运行或指纹不匹配执行完整表检查。索引 SQL 保持原定义并批量执行，补列、种子及管理员检查每次启动执行。记忆、仓库养护、自动 Git 更新、推送及钉钉后台扫描在 HTTP 监听后运行。

- 修改知识原文件路径检查或历史清理前读 `docs/knowledge-stale-record-cleanup.md`。清理仅软删除经当前身份授权、预览指纹复核且无活动任务的失效来源记录；管理员可管理共享资料，其他人员会话仍只读。保留磁盘文件和聊天／任务历史，使用独立数据库客户端和事务；路径失效返回状态提示，继续执行根边界与链接检查。

- 修改资料文件删除前读 `docs/knowledge-resource-deletion.md`。独立删除入口支持正常来源文件；服务端复核 URI／ID、身份与活动任务，生成内容跟随来源隐藏。`can_delete` 只控制界面展示，权限由服务端重新检查。

- 修改坤伴安装包上传、更新检测、平台 URL 切换或版本脚本前读 `docs/kunbuddy-client-releases.md`：管理员发布不可变安装包，客户端更新绑定当前登录平台，切换账号／URL 取消旧请求并清空安装权限；下载及安装前校验哈希。验证使用合成账号、隔离目录和不执行的测试包。

- 客户端登录首页、登录恢复或过期跳转改动前读 `docs/kunbuddy-account-home.md`：首页与订阅设置共用登录链路，平台会话检查区别于上游模型错误；令牌仍由 Rust 保存，公开账号提示不存凭据。

- 修改订阅会话上传、历史补传或人员目录可见性前读 `docs/kunbuddy-session-sync.md`：持久化确认后确定性导出原始 Markdown，仅按服务端登录身份写入，分片无损追加且重试去重；不调用模型、不自动入解析／编译队列。管理员额外读取范围限他人 sessions 目录，写入和编译仍限本人；普通 Key、远程与原生导入会话不自动上传。

- 模型发现与坤伴订阅改动前先读 `docs/kunbuddy-subscription-and-model-discovery.md`。可用模型以供应商列表为准，容量按端点 → 本地公开 `model.json` 补全，未知留空；公开能力不启用 Native V2。`kunbuddy-client` 会话独立于网页和插件会话，转发仅接受已配置模型和固定协议路径，平台密钥只在服务端补充；登录 IPC 限主窗口。验证使用合成账号与隔离数据。

- 多格式转换统一由 `Services/Parsing/DocumentConversionService` 调度，知识库、聊天、项目保留各自授权与产物生命周期；PDF 继续自有 C# 引擎，Office／EPUB 图片沿用 PNG 哈希协议，项目文本模式不得遗留临时图片链接。文档转换统一进入 `Services/Parsing/MarkdownDocumentPlanner` 的确定性标题／段落布局，保留完整 L2，不把章节阈值当模型窗口。解析配置 `parsing` 随任务 JSON 深拷贝，重试沿用。`KnowledgeParsedDocumentStore` 在受控临时目录写齐正文、章节与 manifest 后整体重命名，再用数据库行发布版本；不扫描磁盘选最新。版本标记 `markdown-layout-2`，兼容旧布局和单文件。章节与索引统一经 `MarkdownBundleWriter` 写入；改动目录产物、TXT 编码或 Word 结构前读 `docs/knowledge-markdown-bundles.md`。资源 `_parsed/` 为只读来源投影，章节须校验来源可见性、最新解析 ID、来源哈希、清单路径及内容哈希，不进入原文编译／任务列表；原始文件 URI、个人范围和 RAG 索引不变。语义生成继续读取完整正文。修改前参见 `docs/knowledge-document-parsing.md`，验证全文区间覆盖、表格行、同名标题、取消／失败保留正文及个人隔离。 PDF 图片随解析版本原子发布、写入 manifest 哈希并按章节层级改写相对链接；预览仅用受控 URI 和最新解析 ID，不外链。原文用 PDF.js 分页 canvas，依赖主库／worker 版本须一致。资源 raw 目录按 URI 命名空间组织，旧文件不自动搬迁。PDF 主解析由 C# PdfPig／PDFium 执行，不调用 Python；外置知识库根单独纳入受控范围，保留取消与发布边界；部署须携带原生库，配置和限制见同一解析文档。

- L0/L1 生成按模型窗口及 JSON 转义开销动态分段，UTF-8 字节上界只用于输入估算，不能据此拒绝中文模型输出。API 编译输出使用供应商默认策略（客户端输出参数 0 时省略 max_tokens）；输出空间预留不是硬上限。新编译任务调用次数默认 0 表示不限，正整数为显式上限，历史快照保持；超时、取消、压缩不收敛和真实截断继续失败。与独立 Wiki 证据协议的字符／页数校验区分。见 `docs/knowledge-compilation-skills.md`。

- 知识编译允许显式选择资料、项目或本人原始目录，产物放入该目录 `_compiled/`，默认仍是本人摘要空间；个人来源不能发布到公共目标，生成目录只读。技能由服务器按本人 ID 解析后连同目标保存到任务配置 JSON，重试不重新读取技能新版本。自定义技能存本人设置快照，内置 `llm-wiki/SKILL.md` 作为明确命名的程序集资源；技能不执行脚本。目录指纹包含已发布子文件摘要，不能拿当前任务的技能替兄弟文件生成产物。模型目录读写使用独立客户端和操作内事务。契约见 `docs/knowledge-compilation-skills.md`。

- 知识流式聊天由 `KnowAgent/KnowledgeAgentChatEngine` 执行，沿用 AgentRuntime 事件投影、LLM 客户端和原生工具协议，仅开放所选目录内 ls/read/search/status；模型 ID 必须来自配置目录。上下文指标标明估算，压缩移除整组工具调用与结果并保留当前问题，压缩与聊天共用调用预算。`/compiler` 的每批配置保存在任务可空 `ConfigurationJson`，重试沿用快照，不覆盖全局设置。契约与验证见 `docs/knowledge-agent-streaming.md`。

- 知识产物归属与上下文预算：任务入队时从服务端身份捕获 `OwnerRoot`，后台执行沿用快照；个人摘要和 Wiki 写入本人工作区，原文与 L2 保留资源层。Wiki／语义生成通过 `Services/Knowledge/KnowAgent/`，原文证据完整保留，压缩与生成共用调用预算。修改归属、缓存、任务重试或模型预算时先读 `docs/knowledge-personal-workspace.md`，验证双用户隔离及失败后正文可读。

- 知识任务队列位于 `Services/TaskQueue/KnowledgeCompilationWorker.cs`，领域处理位于 `Services/Knowledge/KnowledgeCompilationHandler.cs`。导入任务在 L2 发布后完成，重试沿用 `MarkdownOnly`。手动语义任务按 L2 → L0/L1 执行，缺少语义服务时报告失败。任务 `Stage` 为可空列。任务中心须补写并覆盖内存终态，阶段缺失的历史任务不得声称已生成语义，可通过重新处理触发。


- 手动语义编译在 `wiki_compile` 队列内先保存 L2，再由 `KnowledgeResourceSemanticService` 生成文件摘要并自底向上生成 L1，L0 从简介提取。`KnowledgeSemanticStore` 用不可变版本和原子 manifest 发布 `.overview.md` / `.abstract.md`；指纹覆盖原文、解析正文哈希和后代资源，缓存失效不得展示为最新。个人语义只汇总到本人根目录，不汇总到 `viking://user/`；不改 RAG 活动索引。`ContentHash` 为可空列；已有无哈希记录回退解析 ID。详情见 `docs/knowledge-resource-semantics.md`。

- 聊天文件粘贴从剪贴板的 `items` 与 `files` 中优先读取有正文的列表，按 MIME 或支持的图片后缀分流。空附件在前端提示通过文件选择器重试，文档和图片上传 API 对缺失或零字节的 `file` 返回 JSON 400。混合剪贴板保留 Excel 单元格文本优先的行为。

- 聊天 Excel 附件 `.xls/.xlt/.xlsx/.xlsm/.xlsb/.xltx/.xltm` 使用 ExcelDataReader 在受控路径直接读取，不调用 LibreOffice、不执行宏；旧版支持 OLE 与原始 BIFF 流，现代格式校验工作簿包结构和解压大小。保留工作表名称、空列位置，支持代码页、取消和提取长度限制。前端粘贴单元格时若同时有表格文字与位图，优先原生文字粘贴；粘贴文件仍走附件上传。聊天 `.doc` 及知识库旧版 Office 预览仍沿用临时目录转换。

- 知识提炼采用 Analysis → Generation 两阶段：宿主确定分段，先分析全部原文，再按段生成并校验证据；模型调用预算覆盖两阶段，校验修正每段最多三次生成调用。队列、提炼和设置操作使用独立 `CopyNew()` 客户端，不跨请求共享连接。任务开始、进度及终态异常均隔离在任务边界；终态写库失败暂存内存并在状态查询时补写，不重复模型调用。草稿插入与文档成功状态在同一短事务内提交。

- Office 预览在 `KnowledgeOfficePreviewService` 中进行，与模型提炼无关；返回经过编码的受限 HTML，前端必须使用无权限 sandbox iframe，不得开放脚本或外链。DOC/XLS 仅在临时目录调用配置的 LibreOffice 转换，不修改 raw。提炼进度来自解析阶段和已校验证据覆盖率，不用计时器伪造百分比；取消必须传递到模型调用，`cancelling` 仍视为活动任务以防重复提交。队列列表只包含 `wiki_compile`，不混入 RAG 任务。

- 知识库创建/上传仅写入 raw，不自动索引或提炼。`knowledge_compiler.retrieval_mode` 默认 `wiki`：使用 Codex CLI/LLM API 读取知识表示层并校验引用；`rag` 才使用活动索引。查询不得写草稿或原文。规则与验收见 `docs/knowledge-wiki-retrieval.md`。

- 知识提炼的供应商无关循环位于后端项目内的 `backed/Services/Knowledge/Core/` 文件夹，与 AiAgent 后端一起编译和部署，不单独创建类库项目；仅接收文本与 `IKnowledgeModel`，不依赖 ASP.NET、数据库或文件系统。`KnowledgeModelAdapter` 复用现有 Codex/API 客户端；模型只提出结构化操作，宿主校验原文证据后保存草稿。
- `KnowledgeCompilationWorker` 为单后端实例的独立有界队列，任务类型为 `wiki_compile`；不得混入 `GetLatestJob` 的 RAG 索引进度，也不得改变活动索引版本。重启中断应标记失败供用户重试，不自动重复模型调用。旧 `/process` 接口保留同步返回契约。
- 公司／项目归属保存在知识库 `MetadataJson.organization`，保存时保留其他键。这是目录分类，不是新的租户或项目授权边界。

- 所有后续新增的实体字段必须显式标注 `[SugarColumn(IsNullable = true)]`；除非已明确完成现网数据迁移、回填和非空约束验收，不得新增非空列。

- 聊天图片附件必须先以不透明附件 ID 上传到后端受控临时目录；校验真实图片签名、大小、数量和当前用户归属后，才可转换为 Codex app-server 的 `localImage` 输入。发送后应将图片迁移到按用户和会话隔离的历史目录，并在聊天消息元数据保存不含真实路径的附件信息。不得接受浏览器提供的本地路径、将路径拼入 shell，也不得假定第三方 CLI 兼容该协议。
- 第三方 Profile 仅在管理员显式启用 `supports_image_input` 且原图总开关开启时，通过 `ProcessStartInfo.ArgumentList` 的重复 `--image` 接收受控附件路径；该路由跳过 OCR，新会话和 resume 保持一致。历史配置默认不启用原图；独立启用的 OCR 路由继续使用不可信文本边界与 Worker 允许根目录。前端只开放原图能力，模型卡片与总开关统一保存，隐藏旧 OCR 入口；聊天恢复焦点时更新策略并忽略过期响应。修改图片能力、配置投影或附件校验时参见 `docs/codex-profile-images.md`，验证 HTTP/WebSocket 同一策略、原图关闭不静默降级、历史配置兼容与用户归属。
- Codex 聊天的 `codex_sandbox_mode` 只能接受 `full-access`、`workspace-write`、`read-only` 三个服务端白名单值；`full-access` 才可映射为 `--dangerously-bypass-approvals-and-sandbox`，必须通过 `ProcessStartInfo.ArgumentList` 传参，不能由聊天文本或任意配置字符串拼接命令。

- Codex 基础诊断默认记录到本人会话；阶段与服务端生成的诊断编号贯穿 CLI、WebSocket/SSE 和历史记录。仅记录固定分类及允许的元数据，运行账号与实际路径只进服务器日志；CLI metadata 警告不决定终态。修改诊断、失败映射或持久化时参见 `docs/codex-runtime-diagnostics.md`，验证脱敏、取消、真实协议终态及用户归属。

- Codex 模型目录与分版本升级由 `CodexModelPolicyService` 管理。目录版本 7 为旧策略启用 `gpt-6.3-astra`，保留默认模型、聊天切换权限及旧模型的启用状态。该模型支持 `low/medium/high/xhigh/max` 推理等级，前端从策略接口获取模型与推理等级。

- Target framework：`.NET 9`。
- 使用 Furion Dynamic API；领域入口通常位于 `backed/Services/<Domain>/*AppService.cs`。
- SqlSugar 的 `Queryable` 排序不要使用 LINQ 的 `ThenBy`/`ThenByDescending`；多字段排序使用 `.OrderBy(x => new { x.Field1, x.Field2 })`，需要倒序时使用 SqlSugar 对应的 `OrderBy` 重载。
- DTO JSON 字段使用 `[JsonPropertyName]` 并与前端类型保持一致。
- 文件修改采用临时文件 + 原子替换；所有工作区路径必须验证仍在允许的根目录内。
- 不把业务逻辑塞进 `Program.cs`；仅在其中完成依赖注入与中间件配置。

### 主要领域

- 修改变化地图的 Git 采集、快照、过滤、证据或 AI 解读前，读取 `docs/change-atlas.md`。实现位于 `Services/ChangeAtlas/`；验证使用合成仓库和模型替身，检查版本固定、项目/用户隔离与迟到响应处理。
- 变化地图保持白色主题；模块／文件树按真实相对路径分层，改动关系链只连接快照内提交与文件，不表示函数调用。AI 流式解读先验证身份与快照访问，使用同一快照的运行连接及独立分析会话；仅发送固定阶段提示和校验后的结果，不将模型中间输出当作正式解读。

| 领域 | 位置 | 说明 |
| --- | --- | --- |
| 设置 | `Services/Settings` | 模型供应商与目录配置 |
| 聊天/Agent | `Services/Chat` | WebSocket/SSE、工具协议、Agent loop |
| 知识库 | `Services/Knowledge` | 文档、索引任务、RAG 状态 |
| 代码库 | `Services/CodeRepository` | 受限服务器目录、Git、索引 |
| 看板 | `Services/DashboardApp` | 工作区、预览运行时、Git、AI 文件操作 |

## 前端约定

- Codex 额度入口为 `CodexQuotaButton`，读取已登录接口 `/api/v1/chat/codex/quota`；服务端通过独立只读 app-server 调用 account/read 与 account/rateLimits/read，不启动 thread/turn，不读取认证文件。前端将 used_percent 转为剩余百分比与剩余进度条，按真实窗口长度命名；账号只显示固定文案“本地来源账号”；响应及缓存不含邮箱或脱敏账号字段。额度属于后端运行账号，内存缓存成功结果 30 分钟、错误 1 分钟，并发查询串行复用；不得混同网页用户的个人用量或输出原始账号／凭据。见 `docs/codex-local-quota.md`。

- 聊天输入区入口集中在 `ChatComposerMenu` 的「+」菜单，未选择时收起技能、目标和可视化面板；`/` 共用技能／目标选择，选择不发送。目标设置用弹窗和已选标签；每次成功 startStream 后以 submission 序号消费本次选择，完成／结束状态隐藏标签；弹窗可删除草稿或通过既有 end 结束目标，保留历史和版本，活动目标须先暂停。新目标默认／上限 1000 万，管理员通过 Codex 模型策略的 goal_max_token_budget 修改；网页省略预算，由后端读取当前策略，显式预算不得超过上限；恢复已有目标沿用原预算。切换项目／会话关闭旧菜单，激活序号只响应当前组件内的显式操作。修改时同步 `docs/chat-goal-mode.md` 与 `docs/chat-explicit-skills.md`。

- 聊天侧栏码云任务处理复用 `EnterpriseIssuePicker` 的可选 `onProcess`、工作项关联与聊天交接接口；使用 Portal 避免侧栏裁剪。仅显式处理产生的单次浏览器标记可自动发送，等待交接与聊天配置准备完成，普通关联／模板预填仍由用户发送。参见 `docs/chat-gitee-task-processing.md`。

- 聊天资料库由 `ChatLibraryPanel` 汇总本人上传与当前授权项目文档，过滤文档白名单及源码／构建目录；修改时间仅表示最近更新，不证明 AI 生成归属。项目资料关联复用 Markdown 引用，历史附件经本人内容接口取回原文件并重新走上传校验；切换项目／会话须取消旧下载并阻止旧附件插入。个人上传列表和下载须显式限定当前用户，管理员查看他人资料仍走独立管理接口。侧栏新增菜单和空面板隐藏任务／终端，项目运行日志入口保留。

- 仓库根目录文档与子目录共用资料扫描、预览和原文件下载；`/D:/...` 引用须先规范化为 Windows 盘符路径，再校验项目与仓库归属，不得按同名文件回退越权路径。

- 知识工作区的面板宽度与滚动由 `KnowledgeWorkspacePanels` 管理，目录、预览、终端各保留单一滚动区域；窄屏按容器宽度堆叠。文件处理弹窗使用 `/knowledge-resources/processing`，从可见资源树取文件并按文件查询最新 `wiki_compile`，保留正文状态与任务状态的区别，读取时覆盖内存终态；不能用任务中心最近列表代替全量文件状态。

- 聊天文档链接与行内文件引用通过 `ChatDocumentCard` 显示，预览与下载共用 `resolveProjectDocumentReference`，仅从当前项目授权资料目录唯一匹配文件；绝对路径需额外经过服务端引用解析。下载获取原始 Blob 并显示请求失败，不将外部 URL 或代码块转换为文档卡片。打开预览时防止跨项目、跨会话及快速连续选择的旧响应覆盖当前选择。旧版 DOC/XLS/PPT/RTF 仅对仓库内文件开放下载与格式说明，不扩大上传转换白名单。

- 聊天图形选择器分为交互图形与 Mermaid 图表；交互图形展示架构、工作流、时序图、数据流、生命周期，Mermaid 保留原有类型并以 mermaid-sequence 区分时序图输出。共用 `aiagent-architecture` version 1，新增可选 `diagramType`、节点 `kind`、边 `style` 均须白名单校验；缺失类型按旧架构图处理。布局与避让位于 `architecture-layout.ts`；时序图不得合并重复消息，edges 顺序即消息顺序。HTML 导出只序列化受控 SVG 和转义文本，禁脚本、禁外部资源，不执行模型 HTML。导出恢复全部节点及边的可见度；离线说明使用原生 details，尺寸开关只使用 CSS。

- 聊天 AI 运行通过 `ChatRunDialog` 多选当前项目的仓库相对入口并组合普通聊天提示词；`ChatRuntimeService` 只消费显式准备请求对应的 `artifacts/aiagent-runs/<requestId>.json`，一次请求仅启动一次。服务端校验项目/仓库归属、路径及链接边界、显式端口和环境变量白名单；清单只描述现有 npm scripts 或可运行 .NET 工程，不接受任意 shell 命令。使用 `CodeRuntimeManager` 管理真实进程树，按后端→前端做 HTTP 就绪检查；端口冲突不能悄悄换端口，部分启动失败回收本组进程。状态、日志、停止接口必须验证项目访问权。浮窗合并 AI 请求与项目托管进程并按 run_id 去重；单进程停止复用项目级停止接口，分组进程使用整组停止，查询失败不能伪装为空列表。测试链接默认按实际运行结果跳转到前端优先的应用端口，未就绪不跳转；`/runtime-test?…&mode=manage` 保留测试管理页。浮窗不续期，测试管理页可见才续期整组；独立端口访问无法计入，必须向用户明确说明。URL 主机来自浏览器当前地址，不声称已验证公网连通。切换项目或会话关闭配置弹窗；正常宿主关闭回收进程，重启不重放旧清单。验证使用临时测试工程，不启动用户真实仓库。

- 正式交互架构图通过 `aiagent-architecture` fenced JSON 与普通聊天消息一起持久化，使用 `chat-architecture.ts` 投影和校验后由 React/SVG 渲染，不执行模型 HTML、不写 public、不增加后端渲染服务。限制 version 1、1–40 个节点、100 条边、100000 字符及字段长度；校验唯一 ID 和边引用。来源为模型标注，不能当作系统验证结论。代码分析范围由 AI 根据问题和已授权项目上下文按需判断，不提供手动路径选择；重试复用已存请求。自动范围与只读提示不是新的权限隔离，实际读取沿用现有项目与仓库授权。可视化弹窗默认选择 interactive，不能用固定示例代替生成入口；固定示例不出现在聊天弹窗。正式画布支持深浅主题、搜索、节点拖动及画布平移，拖动位置仅属于当前视图，JSON 导出保持原始语义数据。正式画布与 Archify 固定示例独立。

- Archify 开发参考页面仅加载 `front/public/archify/` 的固定公开示例。iframe 使用 `allow-scripts allow-downloads`，不授予同源访问；CSP 禁止联网。不可把用户资料或任意生成 HTML 放入公开目录。更新使用固定上游版本和 `front/scripts/build-archify-demo.mjs`，保留许可证；AI 生成接入需另行设计数据校验与产物权限。

- 聊天打包先通过 `ChatPackageDialog` 复用代码库 tree 接口浏览相对路径，只读取目录元数据；选择单个解决方案/工程/JSON 和额外要求后填入聊天，不直接执行命令。切换项目关闭弹窗，异步目录响应在离开后失效；目标路径仅作为提示数据，模型必须重新验证目标存在、根目录边界和构建用途，不得静默换用其他入口。
- 聊天打包入口使用 `front/lib/chat-packaging.ts` 填充普通聊天提示词，由模型判断构建、验证与 ZIP 生成方式。产物统一放在目标仓库 `artifacts/aiagent-packages/` 并配置 Git 忽略；下载复用项目权限及仓库归属校验，仅该目录 ZIP 可作为交付包下载。ZIP 不做文本解析或解压预览。聊天卡片只识别当前项目的相对下载 API 链接，不信任任意外链或本机路径。

- 聊天可视化第一版是发送前的显式文本组合，位于 `front/lib/chat-visualization.ts` 与独立工具栏；只在普通聊天提交时应用，重试直接使用已保存消息，不重复包装或改变 `ChatStreamProvider` 协议。嵌入式编辑器不启用。Mermaid 使用现有 strict 渲染，Markdown 的 pre 组件身份须稳定。此模式的只读描述是模型提示，不是额外权限隔离。
- 图形及 Git 来源在独立弹窗确认后生效；切换项目或会话清空提交选择。Git 历史接口先验证项目访问权及仓库归属，仅分页读取本地 HEAD（每页 50 条），不 fetch、不切换分支；最多 20 条提交元数据作为不可信来源文本随消息保存，不表示已审阅代码差异。

- AppSidebar 使用 56px 图标栏与独立模块内容面板。性能监测页的内容面板直接显示监测菜单。知识中心和任务中心归入研发工作台，在这两个页面保留研发工作台的二级导航。桌面展开默认 296px，可拖动右边缘或用键盘调整至 240–520px，偏好保存在当前浏览器。AuthGate 与侧栏通过同一 CSS 变量同步宽度和内容缩进。收起仅隐藏桌面内容面板，移动端抽屉保留完整内容；保留全局 Ctrl / ⌘ + K、sidebar-toggle 与 mobile-drawer 事件及项目/会话操作。桌面置顶与常规会话行共用标题浮窗，通过 Portal 显示完整标题、所属项目和更新时间。

- 聊天失败的 20 秒自动查询由 `ChatStreamProvider` 管理，复用同一 stream ID 和原始请求快照；`ChatRetryNotice` 随失败回复显示。关闭失败回复时同时移除本地流和对应恢复指针，保留原提问与服务端诊断。重试必须先结束旧请求，停止与成功不能安排重试；错误事件不能广播成功完成事件。
- 原型 PSD 导出逻辑位于 `front/lib/prototype-psd.ts`。导出 iframe 禁止脚本，仅允许同源 DOM 读取，不得同时开启 `allow-scripts`；PSD 缓存必须随 HTML 变化失效。图层为区域像素图层，不得标为原生可编辑文字。

- Next.js App Router，默认开发端口 `3782`，监听 `0.0.0.0`。
- 浏览器始终请求同源 `/api/*`；`next.config.js` 默认将请求转发到本机 `127.0.0.1:5000`，不配置机器 IP。只有前后端分机部署时才显式设置 `NEXT_PUBLIC_AIAGENT_API_BASE_URL`。
- 页面保持轻量；复杂状态放在 Provider、hook 或领域组件中。
- 长列表、终端、聊天内容必须拥有独立滚动容器，不能撑破工作台布局。
- 项目资料树只展示文档白名单格式，不展示代码后缀；PDF/HTML 使用当前页受限 iframe，Office/文本走服务端受控提取预览，下载保留原文件。聊天中的项目资料引用复用右侧资料面板，不得通过刷新或页面跳转打开。
- 看板工作台相关代码在 `components/dashboard-applications/` 与 `lib/dashboard-application-api.ts`。
- 代码库养护入口为 `components/code-repositories/RepositoryMaintenancePage.tsx`；HTTP 契约位于 `lib/repository-maintenance-{api,types}.ts`。后台调度与编译分别位于 `RepositoryMaintenanceService`、`RepositoryMaintenanceBuildService`，测试使用临时本地 Git 远端，不能连接用户仓库。


- Windows 项目运行由 `RuntimeProcessJob` 保持 npm/dotnet 子进程归属，不能以启动器退出代替整组退出。停止成功必须校验 Job 活跃进程及配置端口；不得按端口盲杀其他 PID。关闭不完整时单进程/整组 API 返回 409，界面保留重试入口；测试管理页读取服务端结果，禁止乐观标记 stopped。运行与取消之间的进程发布须持有运行锁。

- 打包/预览的成功流程约定位于 `front/lib/chat-workflow.ts`，两个入口默认复用，可取消勾选重新分析。配方按项目、仓库、入口、要求、模式及浏览器 origin 隔离，保存在目标仓库被忽略的 `artifacts/aiagent-workflows/`；由聊天 AI 校验配置/脚本 SHA-256、环境和本次成功证据后原子发布独立版本。失败不发布成功配方，不重放旧 ZIP 或运行请求，不把脚本交给前端或新增任意 shell API。该约定是 Agent 执行协议，不是服务端已验证的自动缓存；文案不得宣称免模型执行或未经测量的提速。

## Git 规则

管理员历史会话界面位于 `front/components/settings/admin/AdminSessionsPage.tsx`，复用 `MarkdownMessage` 展示助手正文。列表与详情的迟到响应必须隔离；人员筛选沿用管理员 API，列表每页 50 条，滚动到底自动加载，支持刷新和失败重试。接口保留数组返回，通过 offset、ascending 分页，服务端按更新时间和 ID 同向稳定排序；搜索限已加载结果。切换人员、排序或刷新须隔离旧分页请求。只读详情不传入当前用户的项目操作上下文，避免将他人会话的文件引用绑定到管理员工作区。


- 提交信息使用简洁中文或 Conventional Commit，例如 `feat: 增加看板工作区快照`。
- 推送前检查暂存列表，确认不存在本地配置、运行时数据、知识库原文、依赖目录和构建输出。
- 不使用破坏性 Git 命令（如 `reset --hard`）处理未知改动。
- Git 拉取/推送的命令输出应回传给用户；认证失败时不要输出凭据。
- 代码库养护的定时执行仅负责生成建议或编译验证后的变更集；交付仍需有提交权限的用户逐次批准，交付时复核权限、编译快照与基线。仅推送本轮独立 `maintenance/*` 分支。普通变更集 API 不得重新校验、批准或交付养护副本。

## 文档更新

新增或显著调整能力时同步更新：

- `README.md`：面向使用者的能力、启动和安全说明。
- `AGENTS.md`：面向开发者与 Agent 的边界、契约和改码流程。
- `docs/`：需要保留设计理由、实现记录或验收说明时新增专题文档。
- `handoff/`：阶段性交接、实施快照和仍需对照的专题规格；新增或移动交接资料时更新 `handoff/README.md`。仓库顶层只保留项目入口文档，不新增零散规格或交接文件。

## DeepSeek Harness 客户端插件

- 可选客户端网关不得改变原有浏览器聊天和服务端 Agent 行为。
- 本地文件只能由客户端 Harness 的文件系统能力访问；远程 Codex 仅接收有长度上限的显式文本片段，在服务端隔离只读工作区运行，接口不得接受客户端本地路径。
- 插件登录令牌必须短期有效且只保存哈希；密码、令牌和平台模型密钥不得写入配置、日志或源码。

管理员用量统计复用 `/api/v1/admin/usage`，日期 start_date/end_date 为 UTC 自然日且结束日包含在内，最多 3650 天；project_id=0 表示未关联／无法归属。通过 UserId + SessionId 左关联当前会话项目，保留软删除会话用量，禁止读取消息正文。会话数按用户和非空会话 ID 去重，日均轮次分母含零活动日；日历桶补零，跨桶会话数不可求和作为全期去重数。

管理员用量 Excel 导出入口为 `GET /api/v1/admin/usage/export`，沿用统计查询参数、管理员校验及 `GetUsageReportAsync`；`AdminUsageExcelExporter` 使用 ClosedXML 输出五个分类 Sheet。前端以已加载报表的 UTC 起止日期固定导出范围，用户／项目筛选同时传递；用户和项目名称作为文本写入，统计值为数值，禁止通过汇总跨桶会话数推导全期会话数。

- 聊天 ZIP/RAR/DLL 解析位于 `ChatFileAttachmentService.Binary.cs`；压缩包校验签名、加密、路径、链接、数量和展开大小，条目仅写入随机受控临时路径并清理，不递归展开。DLL 使用 PEReader 静态读取，不 Assembly.Load、不执行；支持 .NET 应用程序集 DLL。沿用当前用户附件归属与不可信文本上下文。见 `docs/chat-binary-attachments.md`。


聊天主动技能位于 `backed/Resources/ChatSkills/catalog-v1.json`，仅显式调用，禁止注册到原生自动发现目录或把技能清单放入系统提示词。HTTP／WebSocket 统一经 `ChatSkillCatalog.Apply` 解析服务端正文，保留 `ServerPromptMessage` 与原始消息分离；`skill_invocations` 多选按顺序解析、去重，保留旧单项字段兼容，任意无效项或版本冲突拒绝整次请求。消息元数据保存完整快照数组，重试沿用原消息全部版本；结束边界同时识别旧单项和新数组快照。已发布正文不可覆盖，新增版本须保留旧版本解析。前端多轮选择可结束，切换会话／项目或刷新不自动恢复。改动前读 `docs/chat-explicit-skills.md`，验证未选择不加载、版本篡改、重试、普通聊天结束边界及 `/spec` 兼容。

- 变化地图文件导入试点使用固定 head 的普通 Git blob，保持敏感文件阻止与用户/项目授权。`lexical-imports-v1` 只展示 JS/TS 单行相对导入候选，禁止标成 AST/Graphify/运行验证；新关系不混入旧 Git 改动或 AI 证据。入口显式触发，取消与迟到响应隔离、读取/遍历预算及覆盖缺口见 `docs/change-atlas.md`。

本体模型首轮实现位于 Services/Ontology、components/ontology 及 lib/ontology-*。按用户和项目隔离，加密原子文件存储；所有接口重新检查项目权限，图更新做版本及 DAG 校验。普通预览与保存响应不回显密码。通过显式选择附带数据库密码时，仅当前用户所选网络数据库的凭据可随本轮消息发送。流程只定义不执行；不改 Codex 原生链路。规格与 API 见 design/customer-ontology/phase-1.md、api-plugins.md；旧 HTML 为模拟原型。

?? Markdown ???????????????????????????????????????????????????????process=false????????????????????????????


本体模型入口为聊天右侧工作区的独立页签，可从空白页或「+」菜单打开，与资料库、文件、浏览器切换；不再使用模态弹窗。

对象画布使用 ObjectModelWorkspace 和 OntologySources。测试、保存和按键读取均在服务端按用户、项目、目标清单和模型版本校验；连接配置使用 JSON-LD，普通挂载只包含凭据引用。用户勾选附带数据库密码时，发送接口可解析本轮选中连接的密码，页面须说明其进入消息和聊天记录。勾选的模型仅作用于本轮，重试沿用已发送证据。目标配置及接口见 design/customer-ontology/object-workspace.md。

普通聊天本体命令显示为 `/ontology`，兼容 `/on` 简写。发送时按当前用户和项目探测最多八个已保存的数据库组件，仅将通过只读连接测试的组件组装为 JSON-LD，过滤空模型。快捷入口只带凭据引用。手动预览和挂载发送也会测试选中的数据库组件。编辑草稿、切换项目或会话时取消在途探测并丢弃迟到结果。

聊天原型设计通过输入区「+」显式组合普通聊天提示，不改变工具权限或目标协议；切换会话／项目清除模式。`ChatPrototypePanel` 只提取非流式、非失败消息的完整 fenced HTML，项目文件复用授权文档解析和下载接口，迟到读取取消。预览 iframe 不授予脚本或同源权限；保存复用 design 阶段 prototype-html 模板与项目归属，注解使用 description。PSD 复用现有静态导出，修改的是 HTML 来源，不能标为任意 PSD 图层编辑器。见 docs/chat-prototype-design.md。
