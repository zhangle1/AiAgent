# 反馈工单

- 点击左下角「反馈」，可按全部工单、我的工单和状态查看列表。公开标题、分类、状态和提交时间对已登录用户可见。
- 新工单为「待处理」。超级管理员可改为「已处理」「已结束」或重新设为「待处理」，可附上提交者可见的处理说明。
- 描述、附件、提交人和处理说明仅本人及超级管理员可见。超级管理员必须同时具备 `admin` 角色，并匹配 `Authentication:InitialAdministratorUsername`，缺省账号为 `superadmin`。
- 单次可提交五个附件，每个最多 5 MiB。PNG、JPEG、GIF、WebP 支持预览。PDF、TXT、Markdown、CSV、日志和 JSON 可下载，文本使用 UTF-8。

`/api/v1/feedback` 提供清单与 multipart 创建。详情、状态及附件分别使用 `/{id}`、`/{id}/status`、`/{id}/attachments/{attachmentId}`。详情和附件由服务端重新验证权限。处理结果通过版本校验避免旧页面覆盖新操作。文件及元数据保存在 `DataPath/feedback` 下，部署备份需包含此目录。写操作采用单 API 实例内的串行状态更新与原子替换，新工单在完整写入后才出现在列表中。
