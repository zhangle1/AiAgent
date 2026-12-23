# AiAgent 变化地图 · 代码变更状态图

> Markdown 产品原型 · 2026-11-27 · 页面、流程和接口均为提案，示例使用模拟数据。

## 产品目标

**可行。** AiAgent 已经可以在聊天里渲染 Mermaid 状态图，也能在「变化地图」追溯已提交的文件差异。新增「本轮变更」视图可追踪一次 Codex 运行中的编辑、检查和结束状态。新增「行为对比」视图可回答更接近 pstack `/statechart` 的问题，例如「改完代码后，失败的任务还能不能重试？」 [现有变化地图](change-atlas.md) · [聊天图形能力](chat-interactive-architecture.md) · [pstack `/statechart` 源码](https://github.com/cursor/plugins/blob/b7b93c36be9bcc36a74db438e0fd385d660bc559/pstack/skills/statechart/SKILL.md)

| 用户问题 | 入口 | 图上的节点和连线 |
| --- | --- | --- |
| 这轮 Agent 改了哪些文件，检查有没有跑？ | 聊天回复下的「查看本轮变更」，也可从变化地图进入 | 节点是本轮阶段，连线是观测到的事件。文件和检查挂在对应阶段，可点开证据。 |
| 这次修改改变了哪些业务状态或流转条件？ | 变化地图的「行为对比」 | 节点是业务状态，连线是动作及条件。选中连线能查看两个版本的代码位置、差异和验证结果。 |
| 这段时间是哪几次提交改了这个模块？ | 现有变化地图 | 沿用现有的提交到文件关系图和时间筛选。 |

## 页面原型

```text
研发工作台 / 变化地图
订单中台   orders-api   [提交历史] [本轮变更 ●] [行为对比]

本轮「支付超时后允许重试」                 [回看事件] [对比业务状态]
Codex · 14:32 开始 · 已结束

  排队 ──▶ 执行 ──▶ 编辑 ──▶ 检查 ──▶ 收尾 ──▶ 完成
                    2 个文件    1 项通过

  变更文件                              所选证据
  ● PaymentJob.cs                  M    本轮前后 · PaymentJob.cs
    PaymentJobTests.cs             M    ─────────────────────────────
    LocalNotes.md           运行前已有    - Timeout → Failed
                                        + Timeout → Retryable
  [全部] [有工具证据] [仅工作区差异]        [上一条证据] [下一条证据]

  14:33  文件工具报告修改 PaymentJob.cs
  14:34  PaymentTimeoutTests 通过 · 对应本轮最终文件版本
  14:35  Agent 完成 · 本轮最终快照已固定
```

- 聊天运行支持时，回复下先显示「查看本轮变更」和已观测到的文件数。展开后打开当前会话的变更面板。窄屏先显示阶段和列表，点一条事件进入证据页，返回时保留选中位置。
- 选中阶段会同时筛选文件、检查和时间轴。点时间轴事件可回看当时已收到的证据，点「返回实时」回到最新观测。断线时显示「重新连接中」，继续显示上一次确认的结果。
- 文件栏默认显示本轮前后变化，另有「运行前已有」分组。同一文件存在历史脏改时，先展示本轮前后的差异，并标记该文件运行前已有编辑。
- 从「本轮变更」打开「行为对比」时，可预填选中的变化范围。用户确认版本和流程后才分析。没有可访问的固定版本时，保留文件和已有事件入口。

## 本轮变更的状态图

```mermaid
stateDiagram-v2
    state "排队" as Queued
    state "执行中" as Active {
        state "执行" as Running
        state "编辑" as Editing
        state "检查" as Checking
        [*] --> Running
        Running --> Editing: 收到编辑开始事件
        Editing --> Running: 收到编辑终态
        Running --> Checking: 识别到支持的检查命令
        Checking --> Running: 检查结束或继续修改
    }
    state "收尾" as Finalizing
    state "完成" as Completed
    state "失败" as Failed
    state "已停止" as Stopped
    state "结果待确认" as Unknown
    [*] --> Queued
    Queued --> Active: 服务端领取
    Active --> Finalizing: 执行器进入收尾
    Finalizing --> Completed: 收到已持久化的成功终态
    Finalizing --> Failed: 服务端确认失败
    Queued --> Stopped: 确认取消排队
    Active --> Stopped: 服务端确认停止
    Active --> Failed: 服务端确认失败
    Active --> Unknown: 重启后无法确认执行结果
    Finalizing --> Unknown: 持久化结果无法确认
    Completed --> [*]
    Failed --> [*]
    Stopped --> [*]
    Unknown --> [*]
```

`执行中`包含可反复出现的编辑和检查活动。只收到结束事件时直接显示事件证据，不补画开始。执行中的失败、停止和待确认适用于正在编辑或检查的情况。收尾只能用结构化宿主事件标记，缺少该事件时直接显示已确认终态。手动再次运行创建新记录。结果待确认时保留原记录供核对，后续只有同一命令的可信对账结果可以更正它。

| 界面内容 | 依据及显示规则 |
| --- | --- |
| 哪些文件动过 | `fileChange` 有状态和文件路径时显示「Agent 文件工具报告」，并展示成功、失败或状态未知。工作区快照独立确认文件净变化。工具触及后又改回的文件仍留在时间轴。 |
| 当前有哪些净变化 | 通过执行前和观测时的快照比较。记录当前 `HEAD` 和索引状态，同时记录有界的受控文件内容指纹与必要版本，覆盖已跟踪和允许的未跟踪文件。两个快照内容相同才记为无净变化。原有脏改没有变化时单独列出。 |
| Shell 或其他人改了文件 | 共享目录中的普通 Git 差异标记「来源未确认」。可关联可靠的工具事件，但路径和时间重合只能提供线索。并行运行时每轮仍各自保留事件，快照明确注明可能混入同一工作区的其他写入。 |
| 检查是否通过 | 识别到受支持的检查，且取得结束状态和明确退出码时，可显示该次检查结果。检查前后文件版本一致，且与当前观测版本匹配时，才显示「当前版本通过」或「当前版本失败」。检查成功后文件再次变化，原结果保留为「旧版本通过」，当前版本显示「待复验」。取不到可比版本时显示「检查结果未绑定当前版本」。 |
| 任务是否完成 | 以宿主持久化的 `completed`、明确失败或取消确认判断。断网只改变连接状态。通用 `error` 若无法确认执行结果，显示「结果待确认」。变更采集单独显示完整、部分、失败或不可用，允许任务完成但变更证据不全。 |

## 行为对比原型

```text
行为对比  /  支付任务重试
基线 [提交 a1b2c3d ▾]  待比较 [本轮快照 · 14:35 ▾]  [生成对比]
关注范围 PaymentJob.cs、PaymentJobTests.cs    [查看上次确认版本]

  [状态图]  2 条新增 · 1 条修改                 [只看变动]

选中边「待支付 → 可重试」                    新增 · 已有测试证据
  基线        超时 → 失败                   PaymentJob.cs  旧版本 L84–86
  待比较      超时且尝试小于 3 次 → 可重试    PaymentJob.cs  新版本 L84–93
  检查        超时后能重试                   PaymentJobTests.cs  L46–61
  待检查      3 次上限与并发重复投递
  [查看基线]  [查看待比较版本]  [查看差异]
```

```mermaid
stateDiagram-v2
    state "待支付" as Pending
    state "已支付" as Paid
    state "可重试" as Retryable
    state "失败" as Failed
    [*] --> Pending
    Pending --> Paid: 支付成功
    Pending --> Retryable: 新增 · 超时且尝试小于 3 次
    Retryable --> Pending: 新增 · 发起重试
    Pending --> Failed: 修改 · 超时且尝试已达 3 次
```

1. 用户选择同一仓库的两个固定版本，选中一个业务流程并指定源码入口。候选来自这两个版本中可读取的枚举、显式转换表、分支代码、测试或项目已有的模型文件。
2. 首版让用户确认状态和转换候选。采用流程内稳定的状态、动作和转换 ID 对齐两个版本。显示名修改可以保留原 ID。转换改变目标或条件时标记「已修改」，拆分和合并由用户确认映射，未能对齐的项显示「待确认」。
3. 每条边记录 `from`、`to`、`action`、`guard`、版本、源码路径及行范围。能定位到源码、人工确认、当前版本测试通过和模型检查通过分别展示。缺少证据的边标记「候选」，缺失或截断的版本显示覆盖缺口。无可展示边时说明范围和原因。
4. 用户可以保存流程的关注范围、最后确认版本和关联检查。下次打开面板或固定新版本时，用 Git 差异提示「所关注的代码已变化，待复核」。文件移走、入口找不到或新增写入路径无法确认时显示覆盖待核对。只有完成复核并记录当前覆盖和检查结果后才推进确认版本。 [pstack 的正式验证维护规则](https://github.com/cursor/plugins/blob/b7b93c36be9bcc36a74db438e0fd385d660bc559/pstack/skills/maintain-formal-verification-skill/SKILL.md)
5. 需要验证「支付成功后不可重新扣款」等规则时，再引入 pstack 那样的离线模型检查。用户确认 `Init`、`Next`、业务不变量和探索边界，通过 TLC 得到反例路径，再用真实代码测试回放路径。界面分别显示「模型反例」和「代码已复现」。规则超出模型范围时显示「未检查」。 [pstack 模型与报告约定](https://github.com/cursor/plugins/blob/b7b93c36be9bcc36a74db438e0fd385d660bc559/pstack/skills/statechart/SKILL.md)

## AiAgent 的接入点

| 现有能力 | 原型中的接法 |
| --- | --- |
| `ChangeAtlasService` 与 `ChangeAtlasGitReader` 已固定 Git SHA，按快照成员提供授权差异。`ChangeAtlasPage` 已有提交到文件的关系图和证据区域。 | 在变化地图增加两个入口，复用授权、差异展示、页面布局和取消迟到请求的方式。运行快照有独立 ID 和留存范围，继续用原有历史快照解释提交历史。 [服务](../backed/Services/ChangeAtlas/ChangeAtlasService.cs#L98) · [页面](../front/components/change-atlas/ChangeAtlasPage.tsx#L94) |
| Codex app-server 已处理 `fileChange`，在 `tool_result` 带路径和结果状态。`turn/diff/updated` 目前只转成提示，命令完成也只转成简短状态。 | 在既有消息解析处增加结构化编辑与命令观察记录。适配器提供项目内路径、事件 ID、结果等元数据，差异由受控快照服务生成。 [Codex app-server 解析](../backed/Services/Chat/Codex/CodexChatService.cs#L852) |
| `codex exec --json` 使用独立的 JSONL 解析路径。当前 `filechange` 累计路径并发提示，命令输出用作日志摘要。 | 将它作为第二个适配入口，用真实协议样本补齐文件状态与命令退出码。字段缺失时标记这项证据不可用，工作区采样可独立运作。 [Codex exec 解析](../backed/Services/Chat/Codex/CodexChatService.cs#L578) |
| `ChatTurnExecutor` 先追加命令事件再发送，历史保存后才发成功。`ChatCommandStore` 已按顺序回放。 | 用同一个 `command_id` 关联运行观察记录及递增事件序号，从最后序号重接。事件流只带证据 ID 和有界元数据，补读证据使用授权接口。不从助手 Markdown 或运行提示反推真实状态。 [执行器](../backed/Services/Chat/Orchestration/ChatTurnExecutor.cs#L65) · [命令回放](../backed/Services/Chat/Orchestration/ChatCommandStore.cs#L106) · [恢复协议](chat-command-recovery.md) |
| Git 工作区服务可读取本地状态，现有通用 Diff 方法在 `working` 模式也会刷新远端引用。 | 复用受控 Git 执行器、路径验证和本地状态读取逻辑，增加专用的仅本地快照读取。运行采样禁用网络刷新和外部 diff 程序。 [现有工作区 Diff](../backed/Services/Git/GitWorkspaceService.cs#L332) · [本地状态读取](../backed/Services/Git/GitWorkspaceService.cs#L412) |
| 聊天已支持 Mermaid `stateDiagram-v2`，变化地图还有 JS/TS 相对导入候选。 | 正式界面用结构化状态和原生控件驱动交互，导出时由服务端证据生成 Mermaid。导入候选仍用于依赖探索，业务转换来自单独的代码和模型证据。 [Mermaid 类型](../front/lib/chat-visualization.ts#L12) · [导入探索的覆盖范围](change-atlas.md#文件导入探索试点2026-11-12) |

### 采集与恢复

```mermaid
flowchart LR
    Start[宿主领取聊天命令] --> Base[固定运行前快照]
    Base --> Provider[原 Codex 执行链路]
    Provider --> Events[结构化工具事件]
    Events --> Log[命令事件与证据索引]
    Events --> Sample[合并触发有界 Git 采样]
    Provider --> End[收尾时固定最终快照]
    Sample --> Log
    End --> Log
    Log --> View[回复卡片和变化地图]
    End --> Compare[可选为行为对比版本]
```

- 第一版范围采用网页端、已关联项目、单个已登记 Git 仓库、普通 Codex 流式聊天。服务端按实际执行目录解析仓库与工作区。运行被后台投递后，在 Provider 执行前固定基线。基线失败时继续原聊天并显示「本轮无可靠基线」。目标模式、多仓库和坤伴桌面端可沿各自生命周期扩展。
- 编辑结束或差异通知合并触发采样。运行期间低频检查当前工作区以覆盖普通 Shell 写入，停止运行后结束采样。运行终态前尝试用独立短预算保存最后观测结果。快照与事件原子发布或保留显式缺口，重复事件幂等处理。当前工作区在采样中继续变化时，有界重试后标记「快照不稳定」。分析只使用已固定的证据。
- 提议的新增读接口沿用项目鉴权，查询条件使用 `command_id`、`after_sequence` 或不透明 `evidence_id`。每次读取同时复查本人会话、项目和仓库权限。对于权限撤销、证据过期、敏感路径、符号链接、二进制和截断分别提供可识别的显示状态。由服务端限制文件范围、快照容量和保留时间。历史差异读取固定版本，有缺失时直接提示缺失。
- Git 变更身份由「项目、仓库、实际工作区、命令、固定版本」确定。不能解析到唯一仓库时降级到已授权的运行状态。运行记录、Git 提交、模型检查和实际测试各有自己的结果，页面可从任一证据返回关联的运行及版本。

## 交付顺序与验收

| 阶段 | 达成标准 |
| --- | --- |
| 1 · 本轮变更 | 从聊天点开能看到运行状态、文件、前后差异及明确的证据缺口。用一个已有脏改的合成仓库验证正常编辑、Shell 写入、同文件基线仍有历史脏改、编辑后改回、失败后部分写入、断线补读和显式停止。 |
| 2 · 行为对比 | 在同一仓库的两个固定版本中选择一个流程。能看到新增、删除、修改和待确认的转换，点边打开各自版本的源码与差异。用户保存关注范围后，新版本变动提示复核，未核对时保留旧确认版本。用支付重试示例验证条件变更、改名对齐、旧测试失效和未经验证的候选标识。 |
| 3 · 状态规则检查 | 在明确范围内检查不变量，输出可点击的反例路径和未检查规则。模型反例可与真实代码回放关联，测试失败路径绑定对应代码版本。 |

- 同一轮断网重连后，事件顺序一致，执行次数为一。运行前已有改动不会出现在本轮净变化计数里，同一路径若在本轮继续被修改，可以同时标注已有改动与本轮差异。
- 无文件修改的任务正常结束。出错或停止后仍可查到已经观察到的变更。看见退出码为零的普通命令也不会自动出现「测试通过」。
- 切换项目或会话后，迟到响应不会覆盖新视图。撤权或过期后，旧链接停止读取差异。画布的每项状态都有文字，且可以从列表键盘访问相同证据。

## 相关设计

- pstack 实现与源码证据见 [Cursor pstack 工作流与变更观察分析](../../代码理解/Cursor-pstack-工作流与变更观察源码分析.md)。
- AiAgent 的多模型 Graph 设计覆盖规划、调度与审批。本原型可以消费其未来产出的运行事件。 [多模型 Graph 方案](codex-cli-multimodel-graph-workflow-design.md)
