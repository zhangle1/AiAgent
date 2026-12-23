# AiAgent Bot 与群聊设计

## 建议

在 AiAgent Web 端增加**项目内可复用的 Bot**。用户给 Bot 配置名称、职责和可用模型，然后在侧栏打开它的「主聊天」，或把几个 Bot 加进同一群组，用 `@` 指定谁来回答。**Bot 配置和群聊记录由 AiAgent 后端管理，实际的 Agent 轮次复用现有聊天投递。** 工作画布继续负责有依赖、审批和交付物的任务协作。

例如在「德民」项目创建「项目维护者」和「测试检查员」。单独问项目维护者「现在有哪些报工入口」，再在群里发 `@测试检查员 按上面的发现给出验收用例`。群里按 Bot 显示回复，用户能看出谁在排队、谁已完成。首版 Bot 和房间都属于当前用户及一个项目，群成员是该用户在同项目下创建的 Bot。项目权限变化后重新核验访问。先实现 Web，KunBuddy 随后可接入同一平台接口。

## 现有代码怎么接

| 现有能力 | 可复用的部分 | Bot 需要补的部分 |
| --- | --- | --- |
| [AiChatSession](../../backed/Entities/Chat/AiChatSession.cs) 和 [ChatSessionService](../../backed/Services/Chat/ChatSessionService.cs) | 用户与项目归属、会话历史及助手消息持久化 | 服务端标记 Bot 执行会话，按 Bot 房间授权访问 |
| [ChatDispatcher](../../backed/Services/Chat/Orchestration/ChatDispatcher.cs) → [ChatDeliveryWorker](../../backed/Services/Chat/Orchestration/ChatDeliveryWorker.cs) | 带 `delivery_intent=queue` 的普通轮次由后端持有，同一会话排队，客户端可断开 | 把一条房间消息展开为目标 Bot 的投递，并从已登记命令结算 |
| [ChatCommandStore](../../backed/Services/Chat/Orchestration/ChatCommandStore.cs) 和 [ChatTurnExecutor](../../backed/Services/Chat/Orchestration/ChatTurnExecutor.cs) | 命令去重、事件回放、历史保存后发出带 `assistant_message_id` 的 `completed` | 以 `SessionId + CommandId` 对账，把已保存的回复关联回群消息 |
| [CanvasCollaborationWorker](../../backed/Services/WorkCanvas/CanvasCollaborationWorker.cs) | 已经在服务端构造普通聊天请求、调用 Dispatcher、合并终态，也有重启对账的参考实现 | 借鉴这一接入方式。Bot 轮次有自己的操作记录和权限规则 |
| [AppSidebar](../../front/components/layout/AppSidebar.tsx) | 现有侧栏入口、会话导航和更新机制 | 增加 Bots 区域、Bot 编辑入口和房间页 |

Orca 最值得借鉴的是它把**群消息、群成员会话、每个 Bot 的执行轮次**分别建模，先保存房间消息和轮次，再向成员会话投递。AiAgent 已有自己的后台队列和恢复语义，照这个思路接入即可。 [Orca 创建群组](../../../orca/src/main/bots/bot-group-membership.ts) · [Orca 消息投递](../../../orca/src/main/bots/bot-group-delivery.ts) · [AiAgent 后台投递](../chat-codex-background-delivery.md)

## 产品范围

- **Bot** 保存名称、头像标识、职责说明、模型和项目。修改配置后，新提交的轮次使用新版本，已接收的轮次使用原快照。模型必须来自服务端当前可用目录。
- **主聊天** 是一个单成员房间，用户直接发送即可。**群组**用相同的聊天页，首版由用户用 `@名称` 或 `@everyone` 指定接收者。群内普通消息可以发出，但不启动 Agent。发送前显示将要回复的成员。
- 群内 Bot 各有一份执行会话。同一 Bot 的主聊天和不同群组拥有独立上下文。每个成员都可以看到本帖，以及提交时可见且在预算内的近期群消息。Bot 的输出默认只显示为回复。
- 首版支持个人 Bot、手动触发、文本聊天和受控只读查询。共享给其他人员、自动触发、Bot 互相派单和外部连接器在首版之后评估。代码写入类任务可由用户转到现有工作画布，使用它的审批、隔离工作区和交付流程。 [工作画布协同执行](../work-canvas-node-orchestration.md)

## 模块与接口

```mermaid
flowchart LR
    UI[Web 侧栏与 Bot 房间] --> Bot[Bot 模块]
    Bot --> DB[(Bot 配置、房间、消息和轮次)]
    DB --> Worker[后台领取待投递轮次]
    Worker --> Dispatcher[现有 ChatDispatcher]
    Dispatcher --> Delivery[现有 ChatDeliveryWorker]
    Delivery --> Agent[现有 Agent 与模型调用]
    Delivery --> ChatDB[(聊天命令事件和助手消息)]
    ChatDB --> Worker
    UI -->|读取房间状态| Bot
```

让 Bot 模块统一处理成员解析、权限、幂等和执行状态。前端只发送业务操作，内部的会话编号、权限策略、模型选择和聊天命令编号由后端生成。HTTP 层沿用 Furion 的 AppService 约定，业务代码放 `backed/Services/Bots/`，DTO 放 `backed/Dtos/Bots/`，前端通过 `front/lib/bot-api.ts` 和 `bot-types.ts` 调用。以下为拟定接口，路由命名可在实现时沿用现有前缀。

| 操作 | 拟定接口 | 约定 |
| --- | --- | --- |
| 配置 Bot | `GET/POST /api/v1/bots`、`PATCH /api/v1/bots/{botId}` | 按本人和项目查询。更新带版本号。主聊天可随创建返回 `roomId` |
| 创建群组、编辑成员 | `POST /api/v1/bot-rooms`、`PATCH /api/v1/bot-rooms/{roomId}` | 提交 `project_id`、群名、有序 `bot_ids`；编辑带房间版本。归档也走这里 |
| 打开房间 | `GET /api/v1/bot-rooms/{roomId}` | 返回成员、分页时间线和对应轮次状态，使用房间自己的游标 |
| 发消息 | `POST /api/v1/bot-rooms/{roomId}/messages` | 提交 `client_message_id`、`room_version`、正文和提及的 Bot ID；提交成功返回 `202` 和已接收的轮次 |
| 停止或再次尝试 | `POST /api/v1/bot-rooms/{roomId}/turns/{turnId}/stop`、`POST .../{turnId}/retry` | 停止调用现有聊天取消入口。再次尝试生成新执行尝试，保留旧结果 |

提及选择器把展示名称与稳定 ID 一起带回，服务端验证提及的 ID 属于确认版本的名单。广播在发送时展开并落库。粘贴的 `@名称` 如需识别，由服务端根据当前成员做唯一匹配；遇到同名或成员版本过期，提示用户重新选择。房间读接口返回业务状态和可见回复。首版用活动轮次轮询 `GET` 即可，后续需要逐字输出时再接入由房间授权的 SSE，只投影允许展示的事件。

## 持久化设计

| 拟新增表 | 核心字段与约束 |
| --- | --- |
| `ai_bot` | `Id`、`UserId`、`ProjectId`、名称及头像、职责、服务端认可的模型 ID、`Version`、归档状态 |
| `ai_bot_room` | `Id`、所有者、项目、`Kind`（`direct` 或 `group`）、标题、`Version`、下一个消息序号、归档状态。对同一 Bot 约束唯一主聊天 |
| `ai_bot_room_member` | `Id`、`RoomId`、`BotId`、`SessionId`、加入与退出信息。同一房间同 Bot 最多一个有效成员，历史成员记录继续供旧消息引用 |
| `ai_bot_room_message` | `Id`、`RoomId`、`Sequence`、`ClientMessageId`、请求指纹、正文和发送时间。`(RoomId, ClientMessageId)` 与 `(RoomId, Sequence)` 唯一 |
| `ai_bot_turn` | `Id`、`MessageId`、`RoomMemberId`、`Attempt`、`CommandId`、成员会话内的投递序号、成员与配置快照、稳定的请求输入、状态、`AssistantMessageId`、可公开的错误分类。`(MessageId, RoomMemberId, Attempt)` 和 `CommandId` 唯一 |

群里一条用户消息只保存一份。每个 Bot 的最终回复由轮次引用现有助手消息，按成员顺序展示在原帖下面。已归档 Bot 或退出成员的历史回复使用轮次中的名称快照。成员移出后重新加入时分配新的成员记录和执行会话，已有历史仍可按房间权限查看。群上下文按原帖的可见快照和服务端截断预算构造，新轮次只引入有权读取的历史，并避免把执行会话中已有的同一段历史重复拼入上下文。

成员引用的 `AiChatSession` 使用可空的服务端来源标记，旧数据的空值沿用普通聊天行为。普通会话的列表、详情、重放、重命名、分享、导出、删除以及个人记忆的读写都要核对来源。尤其要覆盖现有后台历史和知识 Git 导出，避免内部提示词与群上下文流入普通会话或共享页面。Bot 房间端点按当前用户、项目和房间权限读取必要的结果。 [现有会话服务](../../backed/Services/Chat/ChatSessionService.cs) · [会话分享实现](../../backed/Services/Chat/ChatSessionShareService.cs) · [团队知识 Git](../knowledge-team-git-implementation.md)

数据库沿用当前 SqlSugar 初始化模式。房间消息和轮次使用同一数据库事务提交，成员版本和序号通过条件更新及唯一索引保证。需要一起创建会话的操作应复用会话创建规则，并让相关写入参加同一事务。后台领取提交后再调用 Dispatcher，避免把模型调用放在事务内。 [初始化入口](../../backed/Services/Settings/ModelSchemaInitializer.cs)

## 发一条群消息的执行流程

```mermaid
sequenceDiagram
    actor U as 用户
    participant B as Bot 模块
    participant D as 数据库
    participant W as Bot 后台任务
    participant C as 现有聊天投递

    U->>B: 发送群消息与目标 Bot
    B->>B: 核对项目、房间版本和成员
    B->>D: 同一事务写入原帖及待执行轮次
    B-->>U: 202 与已接收状态
    W->>D: 按会话顺序领取轮次
    W->>W: 重新核对账号、项目、成员和模型
    W->>C: 用固定 CommandId 提交 queue 请求
    C->>D: 持久化投递、命令及输出事件
    C-->>W: 返回状态和已保存的助手消息 ID
    W->>D: 使用原命令对账并更新轮次
    U->>B: 读取房间时间线
    B-->>U: 展示每位 Bot 的状态与回复
```

### 并发、停止与恢复

1. **受理**。核对用户及房间权限后，先按 `(RoomId, ClientMessageId)` 去重。同编号同指纹返回原回执，即使此时成员版本已经更新。同编号不同内容返回冲突。服务器在事务内冻结目标成员、配置版本、引用范围与稳定的聊天请求参数。执行时再检查当前权限及能力。权限撤销、Bot 归档或成员移出后，待执行任务拒绝启动，活动轮次走现有取消机制。
2. **领取**。提交后唤醒 Bot 后台任务，周期扫描兜底。`queued → dispatching` 用条件更新控制领取。同一成员会话按投递序号领取，同时至多有一个已领取未结算的 Bot 轮次。首次尝试按原帖提交顺序入队；显式重试获得新序号排到队尾；故障恢复沿用原编号及顺序。独立成员会话可并行，受现有 Agent 额度和 Bot 投递并发限制。首版沿用当前单 API 宿主的执行约束。
3. **投递**。设置 `DeliveryIntent = "queue"`，通过 `IChatDispatcher.DispatchStreamAsync` 调用普通聊天模式。后台用当前账号在服务端查身份和权限，不存用户令牌。固定 `CommandId` 随执行尝试持久化。请求正文一旦提交必须可按快照原样恢复，避免触发 `ChatCommandStore` 指纹冲突。角色职责由服务端注入；它是给模型的指令，权限由执行路径的能力限制决定。
4. **结算**。聊天投递受理、开始和完成分别显示。只有命令终态为成功且已有匹配的 `assistant_message_id` 才标为完成。停止先展示「停止中」，以服务端终态结算。若回答已成功保存，则保留成功回复。一个 Bot 失败只影响自己的回复卡片。
5. **重启**。进程恢复后先按 `UserId + SessionId + CommandId` 检查投递和命令。已完成的回填结果；可证明尚未启动的轮次按现有排队协议用原请求恢复；已有提供方启动但结果不明的轮次标为「待核对」，保留可读结果。网络重连只读状态。确认原尝试终止后，用户可手动发起新尝试。

现有队列会在失败、停止和重启后保留挂起标记。Bot 模块应映射这些状态，恢复操作遵从原队列顺序。典型场景是群里两位 Bot 并行答复，其中一位挂起，另一位仍可提交结果。 [普通聊天投递协议](../chat-message-delivery.md) · [命令去重及恢复](../chat-command-recovery.md) · [画布重启对账示例](../../backed/Services/WorkCanvas/CanvasCollaborationWorker.QueuedRecovery.cs)

### 实现前要确认的执行权限

- **运行身份**用房间所有者的当前身份；Bot 有自己的配置 ID，权限取用户项目权限、Bot 范围和 Provider 支持能力的交集。接收、后台领取、真正调用 Provider 前都要重新核验。读取房间、停止和再次尝试也做同样的归属检查。
- **首选接入**是普通聊天的 `read_only` 模式。`ToolDispatcher` 已在工具列表和执行时过滤已知写入工具。Bot 再以服务端允许列表限定可用的查询工具，并在实际调用时检查项目范围。`ChatOrchestrator` 有普通 Agent Loop、Native Runtime 和外部 Agent 分支，首版只开放验证过的路径。Codex 和 DeepSeek Harness 可在各自执行隔离验证完成后加进 Bot 的可选列表。 [聊天分派](../../backed/Services/Chat/Orchestration/ChatOrchestrator.cs) · [工具分派](../../backed/Services/Chat/Agentic/ToolDispatch.cs) · [画布 Provider 准入参考](../../backed/Services/WorkCanvas/CanvasCollaborationService.ProviderAdmission.cs)
- **身份标记由服务端产生**。普通聊天入口即使收到内部 `SessionId`、伪造的 Bot 模式或命令编号，也不能越过 Bot 模块创建执行。后台恢复从持久化关联恢复身份，再验证成员会话及命令归属。可以借鉴画布在 Provider 真正启动前的复核方式。
- Bot 执行会话的个人记忆读写、会话分享和 Git 导出应明确关闭。初版使用用户显式选的项目范围和有预算的群上下文。日志只记录状态、耗时及错误分类，正文与角色配置留在授权数据路径内。

## 实施顺序

| 阶段 | 改动 | 可验收结果 |
| --- | --- | --- |
| 1. 打通单 Bot | 建表和来源标记，提供创建 Bot 与主聊天。先在后端实现 `PostMessage` 和 `GetRoom`，令 Worker 复用 Dispatcher 走一条真实只读轮次 | 刷新或关闭浏览器后能回来看到同一条结果；普通聊天入口无法直接打开、投递、分享或导出内部会话 |
| 2. 打通群组 | 扩展同一房间模型的成员列表、`@` 和广播。接上侧栏与群聊页，展示每位 Bot 的独立状态 | 同一群发给一人只启动一个轮次，广播对每个有效成员各启动一次；两个群的上下文各自延续 |
| 3. 补齐运行恢复 | 加入停止、挂起提示、重启对账和显式重试；验证权限变更、归档和成员退出 | 重试不复制原帖，刷新不触发新的 Provider 启动，停一个 Bot 后其他成员可完成 |
| 4. 扩展入口 | KunBuddy 增加平台房间视图。同项目如需多人共享，先设计人类成员及授权，再考虑更多触发方式 | Web 与 KunBuddy 对同一房间读到相同时间线，平台记录仍由 AiAgent 管理 |

KunBuddy 的本地 SQLite 由 Rust `host-core` 持有。若以后希望 Bot 离线在桌面运行，可借鉴现有 `session_collaboration` 消息和轮次关联，再确定本地 Bot 的存储和生命周期。仓库里的 Roundtable 插件适合一次性讨论，文档明确它由父 Agent 汇总各个 Task 的报告。平台在线 Bot 先走 Web 后端，桌面接入时复用平台身份和接口。 [KunBuddy 架构约定](../../client/AGENTS.md) · [本地协作表](../../client/crates/host-core/src/session_collaboration/schema.sql) · [Roundtable 示例](../../client/examples/plugins/roundtable/README.md)

## 验收重点

| 验收场景 | 判据 |
| --- | --- |
| 一次发送、重复点击、响应丢失 | 同一 `client_message_id` 只存一个原帖，每位目标 Bot 只有一个首次轮次与一次 Provider 启动；同编号改正文得到冲突 |
| 群上下文与版本 | `@` 到的 Bot 能看到当前帖和有界的前文；改名、移出和重新加入不会串用旧执行会话；提交时成员版本不一致提示刷新 |
| 账号、项目和会话隔离 | 另一账号或失去项目权限后无法读、发送、恢复或停止；原有分享和导出路径不暴露内部会话；只读 Bot 无写入和 Shell 能力 |
| 断线与进程重启 | 关闭页面只断开观察；重启覆盖事务后未投递、排队未启动、回答落库尚未回填、已启动但状态不明四种窗口 |
| 停止与多 Bot 并行 | 排队项可取消，运行项以终态为准；某一成员失败或被停时，其他成员继续；同一成员收到的消息依序执行 |
| 老数据与迁移 | 上一版数据库启动后能创建 Bot。没有来源字段的旧会话仍可正常读写；开发环境验证 SqlSugar 表与索引，按部署数据库类型验证升级路径 |

## 开工时先看这三处

1. [CanvasCollaborationWorker.SubmitAsync](../../backed/Services/WorkCanvas/CanvasCollaborationWorker.cs#L326) 看后端现有调用方怎样提交 `ChatCompleteRequest`、观察执行，再从数据库结算。
2. [ChatDispatcher.DispatchStreamAsync](../../backed/Services/Chat/Orchestration/ChatDispatcher.cs#L30) 看什么条件进入后台队列；随后对照 [会话写入](../../backed/Services/Chat/ChatSessionService.cs#L126) 和 [命令事件](../../backed/Services/Chat/Orchestration/ChatCommandStore.cs#L116)。
3. [Orca 的 sendBotGroupMessage](../../../orca/src/main/bots/bot-group-delivery.ts#L38) 看它怎么按 `@` 选成员、保存群消息与轮次并异步触发。按上面的数据模型先把「创建一个 Bot → 发一条消息 → 重新进房间读到同一个回答」做通，再扩展到多人群组。

方案依据本地工作树阅读，AiAgent 基线为 `89f2364a`（含当前工作区未提交改动），Orca 为 `52f2e2776ed`。表名、路由和阶段均为拟议设计；本文未运行应用或验证实际 Provider 行为。
