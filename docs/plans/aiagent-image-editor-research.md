# 坤伴 AiAgent 图像工作台 · GitHub 开源编辑器选型

[V2 工作台设计](./aiagent-image-studio-v2.md) · [V1 交互样机](./aiagent-image-studio.html) · [V1 原型执行计划](./aiagent-image-studio-plan.md) · AiAgent 基线 `955b5b52` 及本地工作区

**最接近网页版 Photoshop 加 AI 的现成应用是 [photobaer](https://github.com/IT-BAER/photobaer)。坤伴第一版建议选 [Fabric.js](https://github.com/fabricjs/fabric.js) 做画布，用自有工程 JSON 保存图层，复用 [ag-psd](https://github.com/Agamnentzar/ag-psd) 导出分层副本。** 如果主要任务是给已有 PSD 用笔刷修图，优先试 [Klecks](https://github.com/bitbof/klecks) 的嵌入版。

决定选型的是一句具体指令——“把海报标题改成‘夏日来信’，右移 40 像素，背景别动”。坤伴需要找准标题层，预览修改，允许撤销，保存后下次还能改字。独立文字对象能直接实现这些操作。只有一张扁平 PNG 时，原始文字和背景已经合并，第一版应让用户新建文字层或导入工程，明确告知哪些内容还可以编辑。

## 七个候选分别解决什么

下表依据上游源码、示例和许可证。集成成本属于工程判断，尚未在坤伴生产环境完成兼容性或性能实测。

| 类型与 GitHub 项目 | 已有能力与一手资料 | 对坤伴的价值和代价 | 许可证 |
| --- | --- | --- | --- |
| 完整应用 [photobaer](https://github.com/IT-BAER/photobaer) | [项目说明](https://github.com/IT-BAER/photobaer/blob/766e90cf63a952cf50f396b433e384f45ba5eb36/README.md)列出 PSD 读写、蒙版、图层样式、智能对象、调整层和 AI 工具 | 重点借鉴图层、历史、AI 预览。引入主程序前要验证浏览器隔离策略、部署拓扑和授权 | [主程序 AGPL-3.0-only](https://github.com/IT-BAER/photobaer/blob/main/LICENSE) |
| 完整应用 [miniPaint](https://github.com/viliusle/miniPaint) | 画笔、魔棒、图层、滤镜。[嵌入示例](https://github.com/viliusle/miniPaint/blob/master/examples/open-edit-save.html)通过 iframe 操作编辑器，[保存源码](https://github.com/viliusle/miniPaint/blob/master/src/js/modules/file/save.js)区分 JSON 工程和图片 | 适合快速验证传统修图工具。示例依赖访问子窗口对象，宜同源自托管，需补图层变更通知和 AI 操作接口 | [MIT](https://github.com/viliusle/miniPaint/blob/master/MIT-LICENSE.txt) |
| 绘画应用，可嵌入 [Klecks / Kleki](https://github.com/bitbof/klecks) | 压感笔刷、防抖、图层。[示例](https://github.com/bitbof/klecks/blob/main/examples/embed/example.html)和[嵌入入口](https://github.com/bitbof/klecks/blob/main/src/app/script/main-embed.ts)提供 PNG、PSD 读写相关方法 | 笔刷修图首选试验对象。须实测文字回编、逐层定位、撤销与缩略图同步 | [MIT](https://github.com/bitbof/klecks/blob/main/LICENSE) |
| 编辑器组件 [TOAST UI Image Editor](https://github.com/nhn/tui.image-editor) | 裁切、标注、滤镜、撤销。[实现](https://github.com/nhn/tui.image-editor/blob/master/apps/image-editor/src/js/imageEditor.js)包含用量统计，[依赖清单](https://github.com/nhn/tui.image-editor/blob/master/apps/image-editor/package.json)引用 Fabric 4.x | 适合截图标注。内网使用应设 `usageStatistics: false` 并核对外发请求。与新版 Fabric 共存需验证依赖和包体积 | [MIT](https://github.com/nhn/tui.image-editor/blob/master/LICENSE) |
| 画布 SDK [Fabric.js](https://github.com/fabricjs/fabric.js) | [对象、可编辑文字、图片、滤镜、序列化](https://fabricjs.com/docs/core-concepts/)和[自定义属性](https://fabricjs.com/docs/using-custom-properties/) | 首选。给对象保留稳定 ID，便于手动和 AI 共用操作。工具栏、图层面板、历史与工程管理由坤伴实现 | [MIT](https://github.com/fabricjs/fabric.js/blob/v740/LICENSE) |
| 画布 SDK [Konva](https://github.com/konvajs/konva) | 图层、拖动、变换和 React 绑定。[复杂文档保存建议](https://konvajs.org/docs/data_and_serialization/Best_Practices.html)与[文字编辑示例](https://konvajs.org/docs/sandbox/Editable_Text.html) | React 场景管理备选。需自行维护文档状态，并通过 DOM 输入框处理画布文字编辑 | [MIT](https://github.com/konvajs/konva/blob/master/LICENSE) |
| 格式库 [ag-psd](https://github.com/Agamnentzar/ag-psd) | [PSD 解析和写入](https://github.com/Agamnentzar/ag-psd/blob/387049670cb89b88fb8fe1b7c01aeacf98dd2e3b/README.md#limitations)，没有编辑界面 | 已有依赖，适合放在格式转换层。图层重绘、合成和交互需由应用负责 | [MIT，另查素材例外](https://github.com/Agamnentzar/ag-psd/blob/387049670cb89b88fb8fe1b7c01aeacf98dd2e3b/LICENSE) |

## 为什么先参考 photobaer 的交互

- **网络位置**　其 [MCP 桥接说明](https://github.com/IT-BAER/photobaer/blob/main/mcp/README.md)采用模型客户端经标准输入输出对接本机进程，浏览器再连接本机回环 WebSocket。坤伴后端在服务器、浏览器在员工电脑时，两处 `127.0.0.1` 指向各自机器。建议沿用坤伴聊天通道，模型只提议针对当前文档的受限操作。用户确认后才应用，发给模型的图像另行征得用户同意。
- **自托管**　上游[构建与部署说明](https://github.com/IT-BAER/photobaer#readme)涉及 Rust/WASM、Worker 及跨源隔离响应头。先在独立路由验证登录、字体、素材和嵌入页面能否一起工作，避免直接调整全站响应头。
- **商业发布**　[MCP 子项目的 MIT](https://github.com/IT-BAER/photobaer/blob/main/mcp/LICENSE)只覆盖该子项目。对主程序的修改版提供网络服务时，应重点复核 [AGPL 第 13 条](https://github.com/IT-BAER/photobaer/blob/main/LICENSE)的源码提供要求。闭源集成前评估组合范围，必要时询问上游商业授权。其他 MIT 项目也要保留版权及许可声明，并逐项核对字体、图标、画笔、示例图片和第三方依赖。

## 工程、成品与本地精修

以 [Fabric 7.4.0](https://github.com/fabricjs/fabric.js/releases/tag/v740) 为候选验证版本。按[官方序列化说明](https://fabricjs.com/docs/core-concepts/)，画布 JSON 侧重视觉状态，SVG 回读也可能失真。建议长期保存自己的版本化文档，用图层 ID、类型、文本、变换、层序和相对素材路径恢复编辑能力。画布对象只携带必要索引。AI 提案绑定文档版本和选区，手动修改后旧提案需要重新预览。

| 交付物 | 本地修改后怎样回来 | 必须提示的边界 |
| --- | --- | --- |
| 工程 JSON 与素材包 | 重新打开工程，按哈希校验相对路径下的素材 | 这是继续改标题、位置和图层的首选。缺图或缺字体时列出清单 |
| PNG、JPEG、WebP | 用本地工具修图后，作为新图层导入或显式替换指定图片层 | 扁平图无法恢复原始图层。JPEG 需选底色，WebP 按浏览器能力启用，核对 [Blob 实际类型](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob)防止静默回退为 PNG |
| SVG | 优先支持基本文字、形状和路径，回导前预览 | 过滤脚本和外部引用。复杂效果逐项提示栅格化或不支持 |
| 分层 PSD | 第一阶段导出 RGB 8 位像素层副本，本地回导另做样本验证 | 保留原件。不要承诺文字、智能对象、蒙版和效果都能继续编辑 |

坤伴的 [package-lock.json](../../front/package-lock.json) 锁定 `ag-psd 31.0.2`。[该版本限制](https://github.com/Agamnentzar/ag-psd/blob/387049670cb89b88fb8fe1b7c01aeacf98dd2e3b/README.md#limitations)包括无法读取 CMYK、不支持 16 位通道或 PSB、只写 RGB，修改文字元数据后也不会自动重绘图层与合成图。现有 [prototype-psd.ts](../../front/lib/prototype-psd.ts) 将 HTML 区域渲染为像素层。可复用写出经验，仍要为画布单独实现逐层渲染和合成。

## 接入前最值得跑的三个验证

1. **项目与缩略图。** 沿用[项目绑定 API](../../front/lib/code-repository-api.ts)，给[现有文件浏览服务](../../backed/Services/CodeRepository/CodeRepositoryIndexService.cs)补充受权限约束的图片读取和缩略图。拖动只更新本地画布与左栏预览，检查网络面板，确保没有逐帧上传整图。
2. **编辑与往返。** 用带中文文字、透明图层和背景的工程验证标题能改、AI 提案能取消、应用后一次撤销、关闭再打开仍能改字。另用真实分层 PSD 和不支持的 CMYK 样本检查告警、合成预览与原件保护。若验收转向像素修图，用相同样本并行验证 Klecks。
3. **只提交本次图像。** [现有 Git 服务](../../backed/Services/Git/GitWorkspaceService.cs)含 `git add --all` 路径。预先放入无关源码改动和已暂存文件，验证新流程按确认清单独立暂存，校验分支、基线与文件哈希，保留原暂存区。下载到本地、保存草稿和推送 Git 分别由用户触发。

具体接口、交付顺序和验收目标见[原型执行计划](./aiagent-image-studio-plan.md)。可先打开[交互样机](./aiagent-image-studio.html)验证三栏操作。
