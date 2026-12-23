# 项目聊天原文件与 Excel 预览

选择 Codex 本地代理，用附件按钮上传 Excel、ZIP 或 RAR。每轮最多四个文档。单文件默认上限为 100 MiB，其他文档仍为 20 MiB。可用 `ChatFileAttachments:MaxOriginalFileBytes` 单独降低原件上限，未设置时沿用已有的 `ChatFileAttachments:MaxFileBytes` 配置。反向代理和站点也应允许相应大小的 multipart 请求。

## 原件分析

- 普通项目聊天对 Excel 和压缩包跳过同步正文转换和文本副本生成。其余文档正常提取，已通过上传校验的文档遇到转换失败时回退到原件。取消请求不会触发回退。
- 浏览器只提交附件 ID。后端验证用户、会话和文件归属，持久化后将最终绝对路径、显示名称和大小以 JSON 交给本地 Codex。原件路径不会写进用户消息、附件元数据或排队请求。重新投递重新解析 ID。运行 Codex 的账号需要能读取这些文件，所选沙箱和本地工具必须可用。识别损坏文件不代表可以恢复内容。
- 聊天输入区、历史消息、资料库中的本人上传 Excel 可单击预览。右侧使用 React Data Grid，支持切换工作表、翻页、横向滚动、调整列宽。服务端 ExcelDataReader 每次返回最多 100 行、32 列，每格最多 512 字符。显示值与公式缓存，不运行宏、不重新计算公式，不还原图表、样式或合并布局。预览失败不影响发送。
- 支持 .xls、.xlt、.xlsx、.xlsb、.xlsm、.xltx、.xltm。Excel 原件校验文件签名或工作簿包结构，现代格式限制 2000 项、声明展开量 512 MiB。ZIP/RAR 原件最多 1000 项、单项 100 MiB、展开总量 512 MiB。拒绝加密压缩包、不安全路径、链接与异常高压缩比的大文件。模型收到按需限量读取、不执行文件的要求，提示本身不构成系统隔离。
- 显式文本提取和其他使用静态解析的入口仍采用下述较小的解析预算。

## 静态解析

- ZIP/RAR 通过显式提取可读取文件清单、支持的文档正文、文本与常见源码。未知格式和嵌套压缩包仅列出名称。
- DLL：PE 架构、节信息；.NET 程序集额外提取程序集名称、版本、依赖、类型和方法名称。支持 .NET 应用程序生成的 DLL。原生 DLL 不提供函数反编译，.NET DLL 不还原方法实现。
- 解析文本通过现有附件上下文交给 AI，标记为不可信证据；不执行压缩包内文件，也不加载执行 DLL。每文件最多 40000 字符，继续使用现有总提取预算与截断提示。

## 边界

使用 SharpCompress 读取 ZIP/RAR，不依赖系统安装 WinRAR。检查文件签名、条目数量、加密、路径及链接；最多 1000 条目、单条目 20 MB、声明展开总大小 100 MB，写出时再次限制实际字节数。条目使用随机临时文件名，解析后清理，不以压缩包路径写入磁盘。

加密、损坏、分卷压缩包不作为支持格式。部分无法解析的条目会显示说明；PDF、旧版 Office 等继续依赖现有文档解析配置。大量文件可能因上下文预算只提取部分内容，可拆包上传。

## 验证

`dotnet test backed.tests/AiAgent.Backend.Tests.csproj --filter "FullyQualifiedName~ChatFileAttachmentServiceTests|FullyQualifiedName~ChatAttachmentHttpTests"`

在本机启动监听 3782 的前端并提供 Playwright 和 Edge 后，设置 `AIAGENT_TEST_CHAT_WORKBOOK_BROWSER=1` 运行上述测试，可在临时 Kestrel 服务上执行文件上传及表格预览。浏览器脚本 `front/tests/chat-originals.browser.mjs` 使用隔离聊天会话与模拟 WebSocket，`GOAL_TEST_TOOLS` 可指向含 Playwright 的工具目录。默认测试不调用真实模型。设置 `AIAGENT_TEST_CHAT_ORIGINAL_CLI=1` 并单独运行 `LargeOriginalsAndUnreadableWorkbookSurviveDeliveryWithoutTextConversion` 可使用合成附件经 AiAgent 的只读 Codex app-server 进行真实分析，会消耗本机账号额度。

覆盖 ZIP、RAR4 存储条目与 .NET DLL 的上传、提取、持久化、重启读取、跨用户拒绝、取消，以及伪造格式、路径穿越、超大条目拒绝。另执行前端 TypeScript 检查。压缩 RAR5/固实包和浏览器完整聊天仍需实际环境验收。
