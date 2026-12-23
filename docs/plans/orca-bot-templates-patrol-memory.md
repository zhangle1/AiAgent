# 从 Orca 借鉴 Bot 模板、定时巡视和记忆文件夹

本文补充 [AiAgent Bot 与群聊设计](aiagent-bot-feature-design.md)。基于用户提供的 4 张截图和本地 Orca 源码 `52f2e2776ed`，AiAgent 对照工作树基线 `89f2364a`。界面描述来自截图，运行规则来自本地实现，下面的 AiAgent 接口与默认值为建议。

## 四张截图透露出的设计

| 截图 | 看到了什么 | AiAgent 可以借鉴什么 |
| --- | --- | --- |
| 1 · Bot 模板 | 左边搜索、按用途筛选，右边展示 PR 评审 Bot 的示例回复、第一步、包含的 Skill 和事件、使用按钮。另有「从链接创建」和「空白 bot」 | 让用户在创建前看清 **会做什么、首次要配置什么、以后会因何触发、结果发到哪里** |
| 2 · Bug 调查主页 | 上面显示 Bot 和事项，中间是「巡视」「整理记忆」，下面是建议，示例是「确认德民工序报工撤销后的数量和状态」。巡视行右侧有时间，源码该位置显示下次巡视；上次巡视在详情内 | 首页同时回答 **现在有什么事、下次什么时候运行、发现了什么**。让巡视、整理和执行中的事项各有状态 |
| 3 · 连接器 | 单独的页签和「添加连接器」，空态提示 Slack、Google、Linear 和 GitHub 等能力 | 模板可以声明所需连接，真实连接与授权由用户在连接器页完成。AiAgent 先展示已有项目数据和账号能力 |
| 4 · 文件 | `bug-investigation` 的文件树显示 `.agents`、`.claude`、`import`、`memory`、`skills` 与 `AGENTS.md`、`bot.json`、`CLAUDE.md`、`MEMORY.md`、`SOUL.md`。目录在图中折叠 | 让角色说明、长期记忆和按需读取的主题都能打开查看。运行器的生成文件可放在高级区，日常只展示用户能理解和编辑的内容 |

## 一、Bot 模板是一份可预览的创建配方

### Orca 怎么做

模板目录按编程、发布与 CI、支持与分诊、规划与文档、运维、个人助理分类。模板记录职责、关注来源、动作和汇报位置，另有首次聊天说明、示例、连接器、Skill、定时计划和事件定义。截图里的 **PR 评审**声明 GitHub `review_requested` 和 `pr-review-checklist`，首次聊天问要覆盖哪些仓库，发现留在 Bot 聊天里。这个模板的 `schedules` 为空。**Bug 调查**则带 `bug-reproduction` 和 Linear 指派事件建议。模板示例在目录里预设，用来帮助选型。 [模板类型与目录](../../../orca/src/shared/bots/bot-templates.ts) · [PR 评审与 Bug 调查配方](../../../orca/src/shared/bots/bot-template-catalog/coding.ts) · [模板详情](../../../orca/src/renderer/src/components/bots/templates/BotTemplateDetail.tsx)

用户点「使用模板」会进入 Bot 创建表单，可以进一步确认职责、运行位置、Agent 和保留的 Skill。目标主机按模板 ID 从自己的目录取内容。确认创建后，角色说明进入 `SOUL.md`，所选 Skill 写入 `skills/<id>/SKILL.md`，日程创建为暂停状态。`import/shared-setup.json` 留下首聊说明、待连接服务和推荐事件，供首轮读入。应用配方失败时，代码尝试清理已创建的 Bot。当前主机缺少模板时，代码允许按用户确认的角色说明创建基础 Bot。 [创建表单](../../../orca/src/renderer/src/components/bots/NewBotDialog.tsx) · [模板创建](../../../orca/src/main/bots/bot-template-create.ts) · [配方应用](../../../orca/src/main/bots/bot-package-apply.ts) · [首聊提示](../../../orca/src/shared/bots/bot-templates.ts#L117)

**两个启用状态要分清。** 模板自带的日程按暂停创建；Orca 的通用「巡视」「整理记忆」有各自设置和默认值。截图里的 Bug 调查 Bot 即使没有模板定时任务，主页也能出现这两行。连接器页还区分外部应用联系 Bot、事件唤醒 Bot、Bot 调用账号能力，每一种都来自实际的连接。 [巡视默认值](../../../orca/src/shared/bots/bot-look-around.ts) · [整理默认值](../../../orca/src/shared/bots/bot-tidy-up.ts) · [连接器页与权限](../../../orca/docs/site/content/docs/bots/connectors.mdx)

### AiAgent 怎么接

保留现有「Prompt 模板市场」用来生成一次聊天草稿。在上篇方案的 `Bots → ＋` 增加 Bot 模板目录，选中后预览示例、首次提问、可用 Skill、巡视重点与授权要求。首批可以做「项目问题调查」「变更评审」「项目待办巡视」三个模板；使用用户已能访问的项目、仓库、资料与任务记录。GitHub 或 Linear 事件留作待连接的能力。 [现有 Prompt 模板市场](../prompt-template-market.md) · [现有 Skill 选择](../chat-explicit-skills.md)

1. 内置目录定义 `template_id`、`version`、名称、分类、角色说明、示例、首聊引导、建议 Skill ID、数据源要求、推荐巡视配置。初期可用后端随版本发布的目录，不需要模板维护后台。
2. 创建确认提交模板版本、项目、模型、选中的 Skill 和用户编辑过的角色说明。后端重新解析目录版本、项目授权与资源可用性；项目缺少资料时，在确认页具体显示缺哪一项。模板升级通过预览差异应用到实例；既有 Bot 保留创建时确认过的配置。
3. 在同一事务写入 Bot、主聊天、角色版本和处于关闭状态的推荐计划。首聊在创建后展示引导，用户决定是否发出；已有草稿继续保留。外部连接持有实际用户授权，模板内容只保存能力要求。创建重试沿用同一幂等编号，避免多出一只 Bot 或重复计划。

## 二、定时巡视产出可核对的建议

### Orca 怎么做

**巡视（Look around）是定时的只读发现。** 目标是找等待用户处理的事，例如待评审、失败的检查、未回复的问题、已有事项的后续工作。用户可以设「巡视重点」。当前代码只给 Claude Code 和 Codex 开放巡视，通过执行层限制读取范围及可用操作。建议由登记为巡视的调用方提交，保存标题、原因、可编辑的提问草稿和可选来源链接。单次最多 5 条，列表默认先露出 3 条。 [巡视设置与建议结构](../../../orca/src/shared/bots/bot-look-around.ts) · [巡视规则](../../../orca/src/main/bots/bot-look-around-policy.ts) · [建议登记](../../../orca/src/main/runtime/rpc/methods/bots-look-around.ts)

| 运行环节 | 当前实现 |
| --- | --- |
| 首次启用 | 支持的 Bot 默认开启。调度器检测到已有对话后登记首次启用时间，至少经过一次设置间隔，才从固定时段选第一个自动运行点。用户也可立即巡视，手动巡视会启动后续排期 |
| 日程 | 主机本地时间，默认工作日 08:00、12:00、16:00、20:00。另有两小时一次、每天两次、仅早晨及是否限工作日。右侧时间来自 `nextAt` |
| 重复与睡眠 | 单 Bot 同时只跑一次巡视。手动巡视若落在下一时段前 1 小时内，可抵掉该时段。主机恢复完整唤醒后可补最近的同日时段，跨日旧时段跳过。额度达到上限时等待重置 |
| 结算 | 后台有独立运行记录，执行约 10 分钟达到时限时走停止流程。失败可展示原因，保留较早的有效建议并按保留规则过期。一串普通失败达到阈值后自动关闭并提示 |
| 建议动作 | 按稳定链接归一化去重，缺链接时用规范化标题。忽略记录在保留期内参与过滤。「开始」在服务端把建议退出待处理列表，打开主聊天并把 `ask` 填到输入框，用户仍需发送 |

代码入口依次为主机调度 tick、计算到期时段、创建独立后台会话、更新建议及运行状态。首页的未读标记由建议时间与用户最近查看时间比较得出。 [调度注册](../../../orca/src/main/bots/bot-look-around-runtime.ts#L118) · [到期时段](../../../orca/src/main/bots/bot-look-around-schedule.ts) · [后台执行](../../../orca/src/main/bots/bot-look-around-runner.ts) · [建议状态](../../../orca/src/main/bots/bot-look-around-state.ts) · [开始与忽略](../../../orca/src/renderer/src/components/bots/bot-up-next-actions.ts)

### AiAgent 怎么接

将巡视做成 Bot 的只读后台运行，通过已登记项目读取任务状态、授权仓库的已提交变更和可见项目资料。先用结构化查询收集有限条证据，交给经过验证的只读模型提炼建议。模板只预填巡视重点。个人 Bot 的开关由用户明确打开，可选 `Asia/Shanghai` 等时区，默认提供「工作日 09:00、16:00」预设。「立即巡视」独立于是否订阅定时巡视，仍使用同样的授权、限流和互斥。运行时可参考现有养护服务的到期扫描及落库领取，实际模型调用继续通过聊天后台投递。 [现有养护调度](../../backed/Services/CodeRepository/RepositoryMaintenanceService.cs#L111) · [现有聊天投递](../chat-message-delivery.md)

```mermaid
flowchart LR
    Due[到期或立即巡视] --> Claim[落库领取并复核授权]
    Claim --> Read[读取已授权的项目事实]
    Read --> Generate[模型提出有来源的下一步]
    Generate --> Save[校验并保存建议和运行结果]
    Save --> Home[Bot 主页显示原因和来源]
    Home --> Draft[点开始并打开可编辑草稿]
    Draft --> Send[用户发送后进入普通 Bot 聊天]
```

- 计划存 `enabled`、时区、工作日、当地时段、重点、配置版本和生效时间。按时区算时段，落库保存 UTC 和规则快照。定时执行以 `(BotId, Kind, ScheduledAtUtc)` 去重，手动以请求 ID 去重。开始前检查当前版本是否仍授权、Bot 是否归档及项目是否可访问。首版按现有单 API 实例运转，数据库唯一键和条件更新负责重试去重。
- 调度只补最近一次仍在有效窗口内的时段，切换开关或时区后从新配置生效处计算。排队任务有状态、超时和取消。恢复时先用原聊天命令查状态，只有确认未启动时才沿用原编号继续；正在执行或结局待核对的命令保留待确认状态。连续失败可暂停并给出可操作的原因。
- 建议包括 `source_type`、`source_id`、标题、原因、草稿、运行 ID、首次和末次出现时间。候选必须来自本次已授权证据，模型写出的链接不能自行扩大访问范围。失败或权限收窄时保留运行状态，返回建议、打开来源以及使用草稿时都复查权限。
- 已有未发送草稿时，让用户选择插入位置。「用建议」可以保留在列表，等首次发送成功再记为已采用，避免只是点开草稿便丢了待办。这是针对 AiAgent 的交互调整。

**德民例子。** 工作日 16:00 读取「报工撤销」相关任务、已提交变更和项目资料。发现验收记录缺少撤销后数量与状态的对照，就生成建议、附上任务或资料引用，并预填「核对撤销前后的数量、状态与验收用例」。没有可信来源时本轮记录「无建议」。用户决定是否把草稿发给 Bot；要执行改码任务时可从结果交给已获批的工作画布流程。 [工作画布任务协作](../work-canvas-node-orchestration.md)

## 三、Bot 记忆文件夹与定时整理

### Orca 怎么做

| 路径 | 用途和写入方 |
| --- | --- |
| `SOUL.md` | Bot 的职责、做事方式和汇报约定。创建时以模板或初始文本落盘；随后由拥有者或其明确指示维护 |
| `MEMORY.md` | 长期记忆的短索引，保存规则、偏好、决策和教训，新增事实带日期。聊天加载时有 200 条索引行上限 |
| `memory/<topic>.md` | 详细主题笔记，索引可以保留一行指针，按需查阅 |
| `memory/journal/YYYY-MM.md`、`memory/archive.md` | 工作事项收尾进入按月日志；被替换或移出的旧事实进入归档。这些是代码中的约定，截图没有展开 `memory/` |
| `skills/<id>/SKILL.md`、`.agents/`、`.claude/` | Bot 的 Skill 和运行器发现路径；实际规则按 Agent 与绑定项目处理 |
| `import/` | 导入资料、共享链接或模板的初始化说明，供首聊阅读 |
| `AGENTS.md`、`CLAUDE.md`、`bot.json` | Orca 管理的运行说明和元数据，已有差异时重新生成。`CLAUDE.md` 指向 `AGENTS.md`。角色和记忆种子只在缺失时写入 |

参考实现见 [Bot 家目录](../../../orca/src/main/bots/bot-home.ts) · [记忆索引上限](../../../orca/src/shared/bot-memory-lines.ts) · [工作日志](../../../orca/src/main/bots/bot-memory-journal.ts) · [Skill 路径同步](../../../orca/src/main/bots/bot-skill-projects.ts)。

**会话取记忆。** 起新会话时读取角色与有限的记忆索引，记忆作为资料引入。已存在的会话在后续轮次通过指纹检测变化，收到索引增删、主题名或短增量；无需反复塞入整个目录。事项、PR、分支提交和执行进度需要回到各自数据源查询。Orca 给正常轮次的记忆改动留回执，受控遗忘会更新记录，直接误删的索引事实可按记录恢复。 [初始上下文](../../../orca/src/main/bots/bot-preamble.ts) · [续轮增量](../../../orca/src/main/bots/bot-turn-memory-update.ts) · [记忆记录](../../../orca/src/main/bots/bot-memory-record.ts) · [记忆历史与撤销入口](../../../orca/src/main/runtime/rpc/methods/bots-memory.ts)

**整理记忆是另一种后台运行。** 本地实现默认夜间、也可每周或关闭。主机 03:00–08:00 窗口里为各 Bot 错峰，在 Bot 空闲且有待整理新聊天时运行；睡过窗口可在本期补做。手动「立即整理」可用于没有新聊天的情况。整理按上次成功处理的聊天游标读增量，读取或提交失败时留在原游标。当前本地源码允许所有已识别的 Bot Agent 跑工具禁用的整理，仓库快速入门仍只列 Claude Code 和 Codex，因此这里以本地实现为准。 [调度判断](../../../orca/src/main/bots/bot-memory-tidy-up.ts#L107) · [整理运行器](../../../orca/src/main/bots/bot-memory-tidy-up-runner.ts) · [Agent 支持判断](../../../orca/src/shared/bot-types.ts#L51) · [快速入门](../../../orca/docs/site/content/docs/bots/index.mdx#what-runs-without-you-asking)

模型给出整理草稿或结构化操作。代码中两种格式并存，部分 Bot 使用按行号和摘要标识的操作格式。宿主验证基线和允许变更，先写接收旧内容的主题或归档，再更新索引，防止索引缩短时丢事实。用户能查看摘要，符合条件可撤销本次 `MEMORY.md` 的变更；已复制到主题和归档的内容会保留。 [整理格式](../../../orca/src/main/bots/bot-memory-tidy-up-format.ts) · [应用顺序](../../../orca/src/main/bots/bot-memory-tidy-up-apply.ts) · [整理结果与撤销](../../../orca/src/renderer/src/components/bots/BotTidyUpReview.tsx)

### AiAgent 怎么接

建议 Web 端先提供 **Bot 专属 Markdown 文件视图**。服务端 SQL 保存文本、版本和来源，通过「文件」页渲染以下逻辑目录。数据库是可并发编辑、恢复和撤销的版本来源。后续 KunBuddy 或需要文件的 Agent 可以按需导出 Markdown，或把当前授权版本投影到一次运行的隔离目录。

```text
德民项目维护者/
  SOUL.md                      # 角色说明，由 Bot 设置维护
  MEMORY.md                    # 长期事实及主题链接
  memory/
    报工撤销.md                 # 可追溯的业务规则与参考资料
    journal/2026-12.md         # 已完成事项的时间线，按需读
    archive.md                 # 已替换的记忆，默认按需读
  skills/                      # 显示获准 Skill 版本和来源
```

1. **先把真实用户数据分开。** AiAgent 现有 `MemoryService` 取当前用户全局和项目记忆，并会保存普通聊天观察。Bot 记忆按 `(OwnerId, ProjectId, BotId)` 归属，以 Bot 自己的来源标记接到聊天上下文和写入入口。Bot 聊天与整理任务不进入个人记忆候选扫描。群里的其它 Bot 只能从获准的房间消息获得上下文；读取某个成员的专属笔记需要该成员会话的授权。 [现有记忆读写](../../backed/Services/Memory/MemoryService.cs) · [候选后台入口](../../backed/Services/Memory/MemoryCandidateHostedService.cs) · [聊天上下文组装](../../backed/Services/Chat/Orchestration/ChatTurnExecutor.cs)
2. **先做写入候选与来源。** 用户可以在文件页直接编辑长期笔记，也可在聊天里点「记住这条」。模型建议的新记忆默认进入待确认变更，保留来源消息或文档、创建时间和旧版本。仅稳定规则进入索引。例如「已确认的撤销校验规则」可以记住，某张报工单的当前数量仍从已授权的业务数据读取。
3. **读取按版本和预算。** 每轮从 Bot 配置读角色，再用角色无关的备注区注入限量索引。主题通过受控 `note_id` 查读，关联资料按当前权限核验。已失效或失去读取权限的来源不继续注入。模型拿不到服务器任意路径，文件端点仅接受当前 Bot 的文档 ID。后续需要导出实际文件时，再执行相对路径、链接与冒名路径校验。
4. **整理是可审阅的变更。** 记忆有新增、替换、移到主题、退役归档几类操作；整理 Worker 读取新增聊天和记忆版本，只生成操作建议。初版用户确认后用事务写新版本、归档和审计。处理游标在候选批次与来源成功落库后推进，待审批次仍可继续处理；读取或保存失败时保留原游标。两次整理基于相同版本时只有一个可应用；版本冲突给预览和重新核对，撤销生成新版本并保留之后的独立修改。用户明确遗忘的条目应留下不含原文的指纹标记，避免旧轮次重新写回。
5. **巡视和整理用不同的能力。** 巡视只提交建议，整理只读取该 Bot 的聊天与记忆快照并产出受限操作。两者均部署为短轮次，独立于主聊天，后台记录采用何种模型、耗时和消耗；设每日次数、并发、超时及输入预算。暂不开放后台自主发外部消息或操作仓库。 [只读工具组装](../../backed/Services/Chat/Agentic/ToolDispatch.cs)

## AiAgent 的数据和实施顺序

| 模块 | 建议新增记录 | 用户侧验收 |
| --- | --- | --- |
| 模板 | 内置 `BotTemplate` 目录；`AiBot` 保存 `TemplateId/Version`、角色和已选 Skill 快照 | 看完示例再创建；模板更新后旧 Bot 职责稳定；失败重试无重复 Bot、计划和 Skill |
| 巡视 | `AiBotSchedule`、`AiBotBackgroundRun`、`AiBotSuggestion`；运行保留时段、配置版本、命令 ID 与终态 | 手动和定时按规则去重；关闭网页仍可结算；无权限来源不会出现在建议中；「开始」只打开草稿 |
| 记忆 | `AiBotMemoryDocument` 和 `AiBotMemoryRevision`，保存类型、来源、版本和作者；候选批次与读取游标可关联到整理运行 | 两只 Bot 之间不会串记忆；打开文件看到当前版本；权限撤销立即影响读取；并发改动后整理不会覆盖新版本，遗忘不会被旧任务还原 |

**推荐第一个交付切片。** 基于上篇的单 Bot 主聊天做「德民项目维护者」模板，同时上线文件页的 `SOUL.md`、`MEMORY.md` 和显式记忆写入。第二步做「立即巡视 → 一条带证据的建议 → 预填草稿」，验证正常业务场景后接定时、白名单数据源和故障恢复。第三步把可审阅的整理、归档、撤销和历史补齐，再按真实需求扩展事件连接器和 KunBuddy 平台视图。这样前三个功能从同一 Bot 实例获得可核对的体验。

**重点回归。** 固定时区测试跨日、睡过时段和重启后的补跑；同一时段重复触发只得到一个记录；开始前权限撤销、模板来源版本变化和 Skill 不再可用都能正确反馈。记忆用两账号、两项目、同账号两个 Bot、以及一个群里的两个成员验证隔离。模拟整理应用前更新版本和应用后进程重启，确认游标、历史和归档都有可恢复记录。

交付为设计分析。截图可见内容与源码行为已对照，AiAgent 建议尚未实现或联调。
