# 性能监测

登录 AiAgent，从左栏进入「性能监测」，侧栏会直接显示监测菜单。监测总览、实时 SQL、阻塞链、主机资源、历史回放、时段分析、SQL Server 诊断、日志与 AI 诊断在同一工作台中切换。实例管理和系统设置面向 AiAgent 管理员。监测账号使用 AiAgent 账号，客户角色无权访问监测数据。普通员工只能查看自己有权限的项目实例、SQL 原文和导出。管理员可管理全部实例。未分配项目的旧实例仍对员工可见。主机探针和独立上传的日志沿用原有员工可见范围。

## 项目和数据库范围

1. 在「实例管理」选择项目，新建或编辑实例。新建实例必须指定 AiAgent 项目。旧实例在编辑时可补选项目，原有历史采样会保留。跨项目移动实例需确认历史采样一起转移。
2. SQL Server 填完地址、端口、监控账号和密码后，离开密码框即自动检索在线且可访问的数据库。编辑时可复用已保存的登录信息。检索不会定时轮询，修改连接信息会取消旧请求。可手动重试或直接添加库名。
3. 搜索和勾选需要的库，单实例最多 256 个。首个勾选的库作为连接库，变更连接库、地址、账号或证书设置需要重新输入密码。保存时验证所有库的访问权限。一次采样只读取勾选范围内的请求和会话，范围按 SQL Server 的当前数据库判断，跨库语句不会按 SQL 文本拆分。旧实例未重新配置时使用原连接库。Oracle 保留服务名或 SID。
4. 实例管理、总览、实时 SQL、阻塞链、主机资源、回放、时段分析和诊断可按项目筛选。实时 SQL 可继续按数据库筛选，同一 SQL 在不同库分别合并。时段分析仍按实例汇总，历史样本沿用采集当时的范围。

## 活动请求为零时怎么看

- 页面显示「已冻结刷新」时，点「返回当前」查看最新采样。「区间 15 分钟」决定趋势图时间范围，实时 SQL 表只展示所选时间点的请求和阻塞源。长请求阈值仅用于分类。
- 总览、实时 SQL 和单次探测报告为 SQL Server 单列「最近已完成 SQL」。后台采样每隔至少 15 秒读取一次计划缓存，取读取前 60 秒内启动且已完成的最近 20 条缓存语句，总览最多展示 5 条。按计划所属数据库过滤，剔除监测器自身查询。开始时间按数据库服务器时间差估算。每条最多保留 2048 个字符，可能为参数化文本，仍可能包含业务值。
- 「日志与 AI 诊断」从已保存的快照读取所选时段内开始的已完成 SQL。按数据库和缓存文本合并，同一次缓存读取只统计一次。没有达标长 SQL 时优先展示「已完成 SQL」，点击语句可查看缓存文本。缓存记录也进入「SQL 合并」、Excel、日志包和 Markdown，峰值取区间内观测到的最大耗时。长 SQL 仍只统计达标的活动请求和导入日志。
- 计划缓存查询在连接库的兼容级别下编译。旧版查询使用 `TRY_CONVERT`，在兼容级别 100 会报 SQL Server 195。修复后只将计划属性 `dbid` 转为整数，无需调整业务库兼容级别。更新后应查看新的采样或单次探测，历史快照会保留当时的错误。
- 缓存执行次数是该计划的累计值。已完成语句不计入活动数、阻塞、长请求或历史执行数。缓存读取失败会显示提示，未缓存、已淘汰、跨库上下文不匹配或落在采集空档的 SQL 可能无法显示。旧采样不回填。如果两张表都为空，核对应用当前连接库和监测范围，并在实例管理中执行单次探测。

## SQL Server 诊断

在「回放与诊断 → SQL Server 诊断」选择项目、实例、数据库，点「开始诊断」。从「监测总览」或「实时 SQL」的「最近已完成 SQL」点「查看慢 SQL 与执行计划」也可进入，沿用当前实例和已选数据库。查看「诊断摘要」的数据源提示，点排查建议跳到对应证据。点击「重新诊断」读取最新结果。一次只读一个库，不在日常轮询里追加查询。

### 数据源与启用

- **慢 SQL** 优先读取当前库的 `AiAgent_SlowSql_<数据库 ID>` 环形缓冲区。若未配置，兼容运行中的 [DBA Dash 环形缓冲区](https://dbadash.com/docs/help/slow-queries/) `DBADash_1` 和 `DBADash_2`。不接管会话，不清空缓冲区，不读取 DBA Dash 仓库、EventFile 或任意文件路径。DBA Dash 使用默认 EventFile 时需另行配置专用缓冲区。双会话切换时可能同时观察到同一次调用。
- 缺少会话时，由 AiAgent 管理员展开「慢 SQL → 查看 DBA 启用脚本」，交给 DBA 在目标库核对名称、数据库 ID、权限、阈值和隐私要求后执行。若已存在同名但停止的会话，先检查定义和停止原因。监测账号无需建会话权限。脚本包含启用及单独停用说明，默认捕获达到 1 秒的 `rpc_completed` 和 `sql_batch_completed`，修改时两个 duration 均使用微秒。脚本设置随 SQL Server 启动，暂停 AiAgent 只停止读取。缓冲区为 1 MiB、最多 2,000 个事件，事件最多延迟约 5 秒派发。结果显示可读范围内最慢 100 次，每条最多 2,048 字符。SQL 可能含参数和业务值。重启、缓冲区轮换或 [XML 截断](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/targets-for-extended-events-in-sql-server) 都可能导致旧事件不可见。无法识别所属库或库名与 ID 冲突的事件不展示。跨库访问按当前库判断。快速语句不能保证全部捕获。
- **基线与计划** 需要 SQL Server 2016 及以上且目标库已启用 Query Store。通过 [Query Store 运行时统计](https://learn.microsoft.com/sql/relational-databases/system-catalog-views/sys-query-store-runtime-stats-transact-sql) 对比北京时间今日截至采集时和昨日全天。只统计成功执行，按聚合记录最后执行时间归日，跨午夜的聚合区间可能有偏差。按次数加权并将微秒换算为毫秒。优先展示按今日执行次数估计的额外耗时较高的 25 条查询，无昨日记录时用今日总耗时排序，不计算涨幅。均耗时上升至少 30% 时列入本地排查，提示小样本。并排展示两日内最近使用的两份不同计划、各自两日加权均耗时及强制状态，比较前 60 个物理算子。计划 XML 超过 256 KiB 时保留统计，不解析算子。不同计划与耗时变化只提供相关性证据。
- **死锁关系** 读取 [system_health](https://learn.microsoft.com/sql/relational-databases/extended-events/use-the-system-health-session) 的环形缓冲区，显示最近 20 次可解析的同库死锁。等待方指向持锁方，标注受害会话、锁类型和请求模式。跨库图、进程库归属不明、超过 64 个进程或 128 个资源的图不展示，每图最多 64 条边。不返回死锁原文。
- **索引分析** 根据 [缺失索引 DMV](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-missing-index-details-transact-sql) 展示收益排序前 30 个候选，统计可能因重启、关闭数据库或结构变更而清空。重复候选最多 30 对，限定同一表和数据空间、键列及方向、包含列和分区位置相同的非唯一无筛选非聚集索引。结果受元数据可见性限制。必须结合真实负载、写入成本和索引依赖验证，系统不执行 DDL。

沿用已保存的加密连接和实例数据库范围，按 SQL Server 版本核对服务端及数据库状态查看权限、对象元数据可见性。任一来源不可用时其余来源仍独立显示。实例暂停时拒绝新请求，修改、删除或暂停时取消在途诊断。每实例限一次并发，单项命令超时 6 秒。业务 SQL 和计划内容不另存到监测库。

### AI 与聊天

默认只生成本地建议。管理员配置已有的 `PerformanceMonitor:Ai` 后，可点「生成 AI 诊断」重新读取并调用模型，依据 S 慢调用、Q 查询、D 死锁、M 缺失索引、I 重复索引编号复核结论。未配置独立模型时，也可使用「预览 Markdown」或「带 Markdown 到聊天」把脱敏数字指标带到新草稿，自行选择 Codex 等代理。不会自动发送。模型输入和预制草稿都排除 SQL、对象名、连接信息、原始报错和 XML。

## 暂停和恢复

管理员可在实例列表或实时页面选择「暂停采集」。该操作停止实例的后台采样、取消在途请求并保留历史，重启或修改采样间隔后仍保持暂停。编辑已暂停的实例不会自动检索。手动检索、测试连接、单次探测和验证保存仍会按需连接，只有「恢复采集」会重新启动周期采样。页面的冻结按钮只固定当前时间窗口。独立主机探针仍按自身配置上报。

## 采集与导入

1. 管理员在「监测配置 → 实例管理」填写 Oracle 或 SQL Server 的只读监测连接，可先测试并查看 Markdown 探测报告，再保存开始采样。每实例独立调度，支持热更新采样间隔、错误退避和历史回放。「监测配置 → 系统设置」可改平台名称及 2–300 秒的采样周期。SQL Server 默认通过系统信任库校验 TLS 证书。通过 IP 或别名连接时，可在「账号与安全」填写证书上的 DNS 名称。内部 CA 签发的证书需要在 AiAgent 后端运行环境安装相应的信任链。若已确认服务器可信，管理员可在「账号与安全」勾选「信任服务器证书」（`TrustServerCertificate=true`）。测试、探测和采样仍使用加密连接，但会跳过证书链和主机名校验，无法通过证书验证服务器身份。该选项默认关闭，仅对当前 SQL Server 实例生效，修改时须重新输入密码。探针主机 ID 可留空。手动填写只支持英文字母、数字、点、下划线和连字符。测试失败时，弹窗会标出错误字段，或区分网络、TLS、登录、数据库访问和读取权限等阶段。
2. 在「实时 SQL」按 SQL_ID、表名、程序、账号、会话等筛选或合并语句。可以查看会话历史和 SQL 原文，分别导出 Excel、Markdown 和日志包。在「历史回放」展开历史阻塞事件，逐帧比较会话和主机数据。
3. 在「时段分析」按日、月、年查看落库样本与峰值。Oracle 实例可在获得相应数据库授权后选择 AWR / ASH，查看采样覆盖、单小时 SQL 排行及 Markdown。
4. 在「日志与 AI 诊断」导入 UTF-8 数据库或客户端日志，以及探针 JSONL。导入文件最多 8 MiB、5000 行。可以按数据库、日志来源和探针主机组合查询，选择时间段和长 SQL 阈值，下载 CSV、Excel、Markdown 或 ZIP 日志包。

结构化日志每行一条。时间可用 Unix 秒或毫秒，也可用带时区的日期字符串。文本日志以带日期的时间开头。没有时区的文本日志按北京时间解释。

```jsonl
{"at":"2026-12-17T10:00:00+08:00","level":"WARN","message":"测试记录","sid":72,"durationMs":62000,"wait":"LCK_M_X","blocker":87,"sql":"SELECT status FROM fixture_orders WHERE id = ?"}
```

采样明细默认保留 7 天，分钟汇总保留 400 天，上传日志和审计记录保留 90 天。SQL 时长、等待以及合并执行数都按观测口径统计。仅有部分样本时，报告列出采样覆盖和缺失证据。导出的 SQL 与日志可含业务值，预览时可删改。

## 把 Markdown 交给指定 AI

- 在「实时 SQL」或「日志与 AI 诊断」点「带 Markdown 到聊天」，直接将区间报告带入新聊天草稿。诊断页会带上当前填写的问题。也可以在 SQL 原文详情中只带入所选语句。草稿不会自动发送，请在发送前检查业务数据。
- 要先编辑报告，可点「预览 Markdown」。单条会话、探测结果和时段分析仍可点「准备 Markdown 分析」。在日志诊断页也能用「打开 SQL / Markdown」读取已有的 `.sql`、`.txt` 或 `.md`。SQL 文件使用 UTF-8 或带 BOM 的 UTF-16。
- 编辑预览中的问题和 Markdown，下载、复制，或点「带到新聊天」。报告和问题进入普通聊天草稿，发送由用户确认。15 万字符以内使用消息正文，可在聊天输入区选择可用代理和模型。更长的报告使用 Markdown 附件和 Codex，附件大小上限为 5 MiB，同时受聊天上传配置约束。要用其他模型分析长报告，可缩小采样范围或删减报告。
- 「AI 协同诊断」还可以生成脱敏统计摘要。启用独立兼容模型配置后，管理员可以直接提问，外部请求复用观脉的摘要接口。该模式只提交统计摘要和用户填写的问题。

## 服务和探针

代码由 AiAgent 后端直接注册和运行，API 根路径为 `/api/v1/performance-monitor`，SignalR 位于同路径下的 `/live`，不能使用 WebSocket 时会轮询。默认使用 `backed/data/performance-monitor/monitor.db`，与 AiAgent 主库独立。初次启用不会创建演示库或监测实例。观脉旧部署的数据库、账号和凭据不会自动迁移，目标连接由管理员重新登记。SQL Server 和 Oracle 监测主库按原有 `gm_` 表结构初始化，建议使用专用库或方案。

| 配置项 | 用法 |
| --- | --- |
| `PerformanceMonitor__Storage` | `sqlite`、`sqlserver` 或 `oracle`。默认 SQLite |
| `ConnectionStrings__PerformanceMonitor` | SQL Server 或 Oracle 监测主库的连接串。通过部署环境注入 |
| `PerformanceMonitor__ProbeKey` | 启用在线探针上报。探针端使用相同的 `GUANMAI_AGENT_KEY` |
| `PerformanceMonitor__Ai__Endpoint`、`PerformanceMonitor__Ai__Model`、`PerformanceMonitor__Ai__Key` | 可选的兼容模型端点、模型和凭据。使用普通聊天分析无需设置 |

探针位于 `tools/performance-probe`，保留 Windows 服务、单次采样、前台持续上报和离线记录模式。用 `cargo build --locked --release --manifest-path tools/performance-probe/Cargo.toml` 编译。在线部署将 `GUANMAI_SERVER` 设为 AiAgent 的 HTTPS 基址，设置 `GUANMAI_HOST_ID` 和 `GUANMAI_AGENT_KEY`，然后执行 `guanmai-agent.exe --once` 验证。接口经 `/api/v1/performance-monitor/host` 接收样本。离线采样只需设置 `GUANMAI_HOST_ID` 和 `GUANMAI_RECORD_FILE`，将 JSONL 导入日志诊断即可。

## 验证

```powershell
dotnet test backed.tests/AiAgent.Backend.Tests.csproj --filter FullyQualifiedName~PerformanceMonitor
cargo test --locked --manifest-path tools/performance-probe/Cargo.toml
```

浏览器脚本位于 `front/tests/performance-monitor.browser.mjs` 和 `front/tests/performance-dba.browser.mjs`。它使用 Playwright 与 Edge，默认前端地址为 `http://127.0.0.1:13782`，可以用 `PERFORMANCE_MONITOR_TEST_URL` 覆盖。测试覆盖合成账号菜单、项目筛选、SQL Server 自动检索和多选、暂停与恢复、分库合并、Markdown 下载与草稿和移动端抽屉。使用隔离 LocalDB 实例名设置 `AIAGENT_MONITOR_TEST_LOCALDB` 可以实测库检索、访问校验及采样范围过滤。后端测试用隔离 SQLite 验证日志导入、SQL 原文返回和权限。生产 Oracle / SQL Server 采样与探针部署需要使用实际环境验收。
