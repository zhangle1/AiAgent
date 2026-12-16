# 网页 Bot 使用与执行流程

## 从网页开始

后端启动时按原有 CodeFirst 流程创建四张 Bot 表。使用单个 API 实例，配置可用的聊天模型，账号需要有项目权限。网页通过原有同源代理访问 `/api/v1/bots`。

1. 在「聊天 → Bots → ＋」按编程、业务与验收、发布与 CI、支持与分诊、规划与文档、运维、个人助理筛选，或用空格分隔多个搜索词。右侧预览回复示例、第一步、工作清单和所需资料。点击「使用模板」后确认项目、名称、模型和职责。也可直接创建空白 Bot。链接只指向本站内置模板，不携带项目、模型、记忆或个人配置。
2. 点 Bot 名称或完成创建后，直接在中间的主聊天提问。空会话在中间输入，发送第一条后输入框移到底部。Enter 发送，Shift + Enter 换行。点右上角「首页」可查看职责和巡视建议。模板第一句和巡视建议都要手动发送。在「记忆文件」编辑 `SOUL.md` 或 `MEMORY.md`。保存后对新轮次生效，可从最近 20 个版本中选取旧内容，再编辑保存。
3. 点「＋ → 新建群组」，勾选本人同项目的 1–8 个 Bot，可同时邀请最多 32 位同项目联系人。主聊天继续保留。群聊输入 `@项目维护者 核对任务` 只触发该成员，点「@全员」插入 `@everyone`。建群时或进入右上角「群设置」，选择未点名时仅保存、指定一位 Bot 或全员回复。默认仅保存。输入框上方预览回复名单，明确点名优先。引用中的 @ 不算点名，仍执行默认规则。
4. 首页「立即巡视」读取本人当前项目最近更新的最多 8 项未完成任务和 4 条变更摘要。评审、依赖更新、发布和 CI 类模板优先核对变更。按规则展示一条建议及编号、原因，无依据时为空。忽略后同一条记录在更新前保持隐藏。点「开始 · 填入草稿」追加到已有草稿，同一聊天页面切换房间会分别保留草稿，刷新或关闭页面后清空。

## 团队聊天与附件

点击已登录工作台右下角的蓝色聊天按钮，在当前页面展开[团队聊天悬浮窗](../front/components/bots/TeamWindow.tsx)。点右上角 × 或在窗内按 Esc 收起，保留当前会话和草稿。桌面左栏按最近消息时间倒序混排群组和私聊，右栏显示当前会话。桌面首次展开时默认打开最近会话，新消息不切换当前会话。手机上从列表进入会话，点返回箭头回到列表。顶部支持搜索群名、联系人、项目或最近一条消息的摘要。没有私聊记录的联系人列在下方，有多个共同项目时先选项目。私聊不触发 Bot。

右下角悬浮按钮和未读会话头像会显示红点。打开会话且页面可见、消息滚动到末尾后，客户端按实际看到的版本提交已读。收起悬浮窗、停留在旧消息处、切到后台或查看其他会话时保留红点。其他登录窗口同步已读状态。

- 搜索框右侧「＋」可建群。点击群名进入会话，「群成员」可查看群主、联系人和 Bot。「群设置」仅对群主开放。群主可以再邀请或移除联系人和自己的 Bot。被邀请者无需复制 Bot，无权进入群主的主聊天、设置和记忆文件。
- 在发送栏选择「跟随群设置」、单个 Bot、仅发消息或全员回复。选择只作用于当前打开的窗口，显式 @ 优先。默认群策略是仅保存。发送前看「将回复」名单。群主与发起人能停止回复，群主可重试。团队消息复用项目会话 Markdown 渲染，支持实时显示 Bot 回复。
- 上传图片和文件可点「＋ → 文件和图片」、粘贴或拖到输入框。点「＋ → 绘图」画完后确认添加，按原画板规则保存 PNG。每轮最多 4 张图片（含绘图）和 4 个文件。支持只发附件。需要 Bot 分析时，请在同一条消息中指定回复者。
- [BotAttachments](../backed/Services/Bots/BotAttachments.cs) 调用项目会话的上传存储和文档正文提取服务。Codex 复用 `ChatAttachmentPreparation` 与模型图片策略。图形布局和草图请使用支持视觉的模型。普通模型只能参考文档正文和已启用自动 OCR 时提取的文字。无法提取图片文字会明确提示。旧版 Office 二进制文件需先转为新版格式或 PDF。文件按发送人和房间保存，其他成员预览图片走消息授权接口，不开放发送者资料库。
- [BotPeople](../backed/Services/Bots/BotPeople.cs) 只返回有共同项目权限的启用账号。在线状态取自当前 API 实例的 SSE 连接。旧客户端及降级模式保留 75 秒心跳兼容。联系人只显示共同项目的名称和正在执行的会话数，不返回任务正文或会话标题。
- 新成员和重新加入的成员仅可见加入后的消息及附件。共享群的模型上下文从最近一次邀请后开始，同时遵守各 Bot 自己的加入边界。曾邀请过联系人的群不注入个人长期记忆、日志或私人任务证据。Bot 的职责仍会提供给模型，避免把私密资料写在职责中。

```mermaid
flowchart TD
    A[发送文字、图片、绘图或文档] --> B[校验账号、项目和房间权限]
    B --> C[按发送人解析附件并保存引用]
    C --> D[检查重复编号、群版本和实际回复名单]
    D --> E[保存原帖]
    E --> F{是否有回复 Bot}
    F -->|有| G[按成员排队并复查权限与加入时间]
    G --> H[读取可见历史、文档和图片]
    H --> I[Codex 或普通模型]
    I --> J[保存中间输出与最终回复]
    E --> K[按成员发送 SSE 通知]
    J --> K
    K --> L[左栏置顶与未读红点]
    K --> M[当前会话同步正文与进度]
    M --> N[可见且在底部时按版本确认已读]
```

## 团队消息实时更新

- [TeamProvider](../front/components/bots/TeamProvider.tsx) 在登录后的工作台维持一条 `GET /api/v1/bots/events` SSE 连接。切换到项目会话仍能收到消息。连接正常时没有团队列表和空闲房间的定时请求。首次连接、断线重连时拉取授权快照，悬浮窗展开时使用 `directory`，收起时使用 `inbox`。断线期间按退避间隔重连，前台约 12 秒同步一次列表，打开的房间降级到短轮询。
- [TeamEvents](../backed/Services/Bots/TeamEvents.cs) 向当前实例的订阅者投递轻量信号。服务端合并 45 毫秒内的重复信号，写入队列有 64 项上限。慢连接超限后关闭并重新同步。断开订阅不会取消执行。消息提交后发送 `room` 帧，出队时复查会话和项目权限，再附加每人的摘要、时间、版本与未读状态。当前打开的房间按需读取完整内容。进度信号仅使当前房间按需请求 `live`。15 秒空闲注释防止连接超时。
- [BotInbox](../backed/Services/Bots/BotInbox.cs) 按参与者保存摘要，迟到的回复不能越过该参与者的加入边界。已读接口 `POST /api/v1/bots/rooms/{id}/read` 校验版本，旧回执不能清除后来消息的红点。移出成员会删除对应收件记录。
- 项目会话投递开始、结束，聊天命令开始、结束，Bot 开始和结束，以及联系人上下线都会触发 `activity` 信号。悬浮窗展开时合并短时间内的变化，只拉取 `contacts`。同一个会话的投递和命令合并计数，多 Bot 同时回复同一人的同一房间只算一次。暂停排队、已归档和已删除的项目会话不计入运行数。
- 订阅和在线状态沿用单 API 实例约束。多实例部署需要共享事件分发及在线状态。反向代理应允许流式响应并关闭 SSE 缓冲。

## 右键菜单与执行设置

在侧栏右键点 Bot，可重命名、暂停、恢复或打开设置。窄屏点聊天标题栏的设置按钮。桌面端拖动分隔条或用方向键调整宽度。设置中的智能体使用同一个模型目录，普通模型只获取聊天上下文，Codex 对登记项目只读。为防止旧聊天、记忆和群关系跨项目迁移，绑定项目只展示，不提供直接换绑。

执行电脑默认跟随后端，可固定为当前 API 主机。固定后，迁移到另一台机器不会领取这个 Bot 的任务，可切回自动。当前为单实例架构，不能远程控制访问网页的电脑。主机指纹只用于判断是否在同一执行环境。

暂停暂缓排队项，阻止单聊新请求、重试及定时计划，群聊预览和投递都跳过暂停成员。恢复后继续领取。正在运行的回复由该条消息的「停止」控制。前端断开不取消任务。服务进程退出与浏览器关页是两种情况，服务端重启后不会自动重复执行结果不明的任务。

[BotProgress](../backed/Services/Bots/BotProgress.cs) 处理 Codex 回调和普通模型增量。服务端记录最多 24 条带时间的阶段说明，不保存原始命令、工具输出或模型内部推理。正文首段立即落库，后续写入间隔约 250 毫秒。个人 Bot 主聊天仅在有待处理轮次时通过 `GET /api/v1/bots/rooms/{id}/progress` 读取活动消息，前台间隔约 480 毫秒，切到后台约 3 秒。轮次完成后重新读取房间详情。执行步骤沿用普通会话的实时过程面板，展开可看最近 12 条。

## 文件与自动记忆

[BotMemory](../backed/Services/Bots/BotMemory.cs) 使用 SQL 版本记录实现文件视图。AGENTS.md 展示执行约定，CLAUDE.md 引用它，bot.json 根据当前配置生成。三者只读，无主机绝对路径。SOUL.md 和 MEMORY.md 分别是角色与长期记忆，主聊天和未共享群组新轮次读取入队时的版本，共享群仅读取职责。

默认开启自动记忆。主聊天成功后，从用户提问首行识别「记住」「我偏好」等明确表述，去重后追加到长期记忆。其余问题保留最多 140 字的首行摘要至 memory/工作日志.md，按北京时间跨日合并到 memory/近期.md，保留最近 36 条。新主聊天轮次最多参考 8 条近期记录。系统按规则跳过疑似凭据、邮箱和链接，不写入模型回复、命令输出或群聊。避免在聊天里提交敏感信息。关闭自动记忆后停止自动记录与近期召回，手动编辑和已有长期记忆仍生效。清空文件不删除聊天历史或旧版本。

[BotSettings](../backed/Services/Bots/BotSettings.cs) 检查定时计划。巡视默认仅手动，可设为每 1、4、12 或 24 小时。达到无活动天数时会在任务建议中标记。巡视不触发模型调用或消息发送。

## 换成员与发送冲突

「群设置」和建群共用 [成员选择器](../front/components/bots/BotGroupSettings.tsx)。移出成员时取消本群该成员的排队项，向运行中的回复请求停止。历史回复保留署名。新加入或重新加入的成员从加入后的消息开始，不能重试上次在群里的任务。Bot 本身的职责与记忆保持不变。

服务端 [BotGroups](../backed/Services/Bots/BotGroups.cs) 通过 `PUT /api/v1/bots/rooms/{id}/group` 接收成员、群版本和默认回复策略。旧群的空策略等同版本 1 和 `none`。每次变更增加版本号。发送先按房间和消息编号去重，再检查版本与网页预览的收件人。冲突返回 409，网页保留草稿，用户核对后再发。群原帖只记录提交时最近 14 条可见消息的编号，执行和重试时再按成员加入边界筛选。

升级前端和后端时一起发布。启动补列为 `ai_bot_room.GroupPolicy` 和 `ai_bot_entry.HistoryIds`，均允许为空。旧原帖没有历史编号时沿用原来的有界查询。回归用例见 [BotRoomTests.Groups](../backed.tests/BotRoomTests.Groups.cs)。

## Codex 和普通模型

创建页通过 [BotModelPicker](../front/components/bots/BotModelPicker.tsx) 选模型，主聊天复用普通对话的 [ChatModelPicker](../front/components/chat/ChatModelPicker.tsx)。后端可运行 Codex 时，创建页优先选用管理员配置的默认 Codex 模型。CLI 不可用时会标出原因，可重新检测或选择普通模型。CLI 检测仅确认程序可运行，实际使用还需后端运行账号已登录、项目目录可访问。已有 Bot 保留原模型。在主聊天中点击「选择模型和智能体」，选好模型及推理强度后关闭弹窗即可保存，草稿会保留。

[BotModels](../backed/Services/Bots/BotModels.cs) 的模型目录取自后端环境探测、Codex 模型策略及普通模型设置。模型和强度在保存及执行时按当前策略复核。每条新回复保存对应成员的模型及强度，排队期间切换不影响已提交的回复。群里每位成员独立选择模型。模型停用或执行失败会显示错误，用户可以切换后重试。

Codex 可以在用户有权访问的登记项目目录中以只读沙箱检查代码，按房间、用户和成员分配运行标识。主聊天与群聊通过 Bot 自己的历史拼接上下文。内置模型使用临时线程，配置的 CLI Profile 使用临时 exec，不读写普通聊天的会话绑定。普通模型依据用户输入、记忆和项目证据作答。工作清单随创建写入 SOUL.md。需要外部资料的模板会注明输入要求，部署监控、CI 排查等由用户手动发起。

## 从代码开始

沿一条消息阅读，先看 [BotSidebar](../front/components/bots/BotSidebar.tsx) 的创建和导航，再看 [BotWorkspace](../front/components/bots/BotWorkspace.tsx) 的发送、订阅与回退同步，以及 [bot-api](../front/lib/bot-api.ts)。服务端从 [BotAppService](../backed/Services/Bots/BotAppService.cs) 进入 [BotService](../backed/Services/Bots/BotService.cs)，发送、领取和模型调用在 [BotDelivery](../backed/Services/Bots/BotDelivery.cs)，并发和关停在 [BotWorker](../backed/Services/Bots/BotWorker.cs)。

```mermaid
flowchart TD
    A[模板 + 项目 + 聊天模型] --> B[创建主房间、职责及记忆文件]
    B --> C[主聊天]
    S[点击侧栏 Bot 名称] --> C
    B --> D[同项目 Bot 组成群组]
    D --> E[按用户消息解析收件人]
    C --> F[校验权限与发送编号]
    E --> F
    F --> G[事务保存原帖与每位成员的排队记录]
    G --> H{存在目标成员}
    H -->|否| I[仅显示原帖]
    H -->|是| J[后台按房间和成员顺序领取]
    J --> K[复核账号、项目和成员]
    K --> L[职责与记忆版本 + 当前房间前文 + 项目证据]
    L --> M{成员提交时的模型}
    M -->|普通模型| P[ILlmChatClient]
    M -->|Codex| Q[复核模型与强度，按项目只读执行]
    P --> R[增量正文与执行步骤]
    Q --> R
    R --> O[网页读取进度，刷新不重发]
    R --> T[主聊天成功后按设置更新记忆]
    T --> N[保存终态与回复]
```

[BotEvidence](../backed/Services/Bots/BotEvidence.cs) 负责巡视及聊天的项目证据。巡视只保存本次检查时间、来源指纹和忽略状态，展示时重新查可见记录。任务完成、来源删除或授权变化后不会继续展示过期建议。

```mermaid
flowchart LR
    A[立即巡视] --> B[本人和项目校验]
    B --> C[筛选任务和变更]
    C --> D{有可核对的来源}
    D -->|否| E[暂无新建议]
    D -->|是| F[展示来源和建议]
    F --> G[忽略]
    F --> H[追加主聊天草稿]
    H --> I[用户编辑并点击发送]
```

## 与 Orca 和原方案的对应

学习 Orca 时，可以先在本地 `orca/src` 跟一遍「创建群组 → 发第一条消息」。先看 React 按钮调用哪个方法，再按方法名查主进程，最后看数据写到哪里。

| 阅读顺序 | Orca 源码（相对 `src/`） | 要观察的逻辑 |
| --- | --- | --- |
| 1 | `renderer/src/components/bots/BotSidebarNewMenu.tsx`、`BotGroupMembersDialog.tsx` | 点「＋ → 新建群组」，至少选两位。提交成员 ID，更新已有群时还传 revision |
| 2 | `renderer/src/lib/bot-group-rpc.ts`、`bot-group-catalog.ts` | 记录房间所属主机，刷新列表并打开群聊 |
| 3 | `main/runtime/rpc/methods/bot-groups.ts`、`main/bots/bot-group-runtime.ts` | 搜索 `bots.groups.create` 和 `bots.groups.send`，找到调用边界 |
| 4 | `main/bots/bot-group-membership.ts`、`bot-group-store-tables.ts` | 查看群组、成员和房间如何关联。创建群保留原 Bot 和主聊天 |
| 5 | `renderer/src/components/bots/use-bot-group-composer-transport.ts`、`shared/bots/bot-group-mentions.ts` | 对照发送参数和实际收件人计算，特别是引用中的 @ |
| 6 | `main/bots/bot-group-delivery.ts`、`bot-group-turn-reservation.ts` | 依次跟踪 sendBotGroupMessage、reserveGroupTurns、store.append、deliverTurn、sendAgentTurn |

```mermaid
sequenceDiagram
    participant UI as Orca 渲染进程
    participant RPC as 主机 RPC
    participant Room as BotGroupRuntime
    participant Store as 群组存储
    participant Agent as 成员会话
    UI->>RPC: bots.groups.create
    RPC->>Room: createBotGroup
    Room->>Store: 保存成员和房间
    Room-->>UI: 返回群组，刷新并打开
    UI->>RPC: bots.groups.send
    RPC->>Room: sendBotGroupMessage
    Room->>Room: 确定收件人并预留轮次
    Room->>Store: 追加一条原帖
    loop 每个被选中的本地 Bot
        Room->>Agent: deliverTurn 调用 sendAgentTurn
    end
```

继续看模板时读 `src/main/bots/bot-template-create.ts`，建议转草稿读 `src/renderer/src/components/bots/bot-up-next-actions.ts`。上图只画本地成员的主路径。AiAgent 网页使用 HTTP API，将主机和跨设备的差异留在各自的应用层。

[原房间设计](plans/aiagent-bot-feature-design.md) 提议通过普通 ChatDispatcher 投递。当前 Web 实现让 Bot 独立保存房间和回复，直接复用 `ILlmChatClient` 或 `ICodexChatService`，避免普通会话历史、个人记忆、分享和团队 Git 导出收录 Bot 私有内容。普通聊天投递面板不统计 Bot 轮次。每位成员仅读自己的文件版本和当前房间原帖之前最多 14 条消息。已发布的群回复可以作为后续群消息上下文。项目任务、变更摘要及记忆会传给选定的聊天模型，请按项目数据要求选择模型。

- `ai_bot_room` 保存个人 Bot、群组或联系人私聊。群组引用主房间 ID。可空列 Participants 保存邀请边界、共享起点和私聊标志，Inbox 保存成员各自的消息摘要和已读版本。旧库由启动补列迁移添加 Inbox，升级前的历史消息不批量标为未读。名称在同项目本人范围唯一。
- `ai_bot_entry` 保存原帖与成员轮次。新增可空列 SenderId 和 Attachments。原帖按房间、发送者及客户端编号去重。显式重试追加新轮次，沿用原帖。每个房间的每位成员串行，全局至多 4 个并发。页面关闭后后台继续，重启保留排队项，已执行但结果未知的轮次标记待核对，由用户决定是否重试。
- `ai_bot_revision` 追加保存文件版本，旧版本提交返回 409。文件名固定，内容存 SQL，不读写宿主文件。历史包含旧内容，清空当前文件不会清除历史。
- `ai_bot_patrol` 记录最近一次手动或定时巡视。新增房间设置以及消息进度列均可为空，旧 Bot 默认启用，跟随后端。升级时一同发布后端与前端。

## 验证

在已安装 Codex CLI 的机器上，设置 `AIAGENT_BOT_TEST_CLI=1` 可运行 [CLI 联调测试](../backed.tests/BotRoomTests.Codex.cs)。它为 CLI 分配临时工作目录和配置目录，向本机随机端口的 Responses 测试接口发送合成问题，检查模型、推理强度与回复落库。

从仓库根执行 `dotnet test backed.tests/AiAgent.Backend.Tests.csproj -c Release --filter FullyQualifiedName~BotRoomTests`。测试使用临时 SQLite 和替身模型。浏览器用例需先启动网页开发服务，并设置 `AIAGENT_BOT_TEST_URL` 为本机前端地址。若 Playwright 安装在仓库外，设置 `AIAGENT_BROWSER_TOOLS` 为含其 node_modules 的目录。可选 `BOT_SCREENSHOTS` 指向已有截图目录。

[浏览器测试](../front/tests/bots.browser.mjs) 在 Chrome 中运行。测试进程在随机本地端口映射 Bot 控制器、临时附件服务及测试模型放行开关，使用合成账号、项目和模型。浏览器拦截其余 API。检查模板创建、记忆持久化、巡视不自动发消息、草稿保留、群聊双回复、右键操作、分隔条、窄屏侧栏和真实关闭标签页后的后台执行。两个独立浏览器上下文验证邀请、单 Bot 选择、图片与文档、绘图、跨用户实时回复、联系人私聊、项目运行状态、红点、消息置顶、搜索、手机布局、断线补收与空闲请求次数。[团队测试](../backed.tests/BotRoomTests.Team.cs) 覆盖权限撤销、重入边界、OCR 结果传递及运行状态隔离。实际部署前另行验证目标 SQL Server 升级及已配置模型连通性。
