# 管理配置、项目权限与审计规格

## 目标

为内部部署提供一个唯一的初始化管理员和可扩展的管理员角色。管理员可以创建账号、分配聊天可选项目、只读审计其他用户会话，并从全员维度查看 Token 消耗。

## 身份与初始数据

- 启动 CodeFirst 后，服务先检查是否已有未禁用的 `admin` 账号；有则不执行初始化。
- 发布版在没有任何用户的库中首次启动时，默认创建 `superadmin`，初始密码为 `123456`。数据库只保存带盐的密码哈希。
- 本地 `Development` 保留随机口令引导。两个初始化配置都未提供、没有可用管理员且启动终端未重定向时，生成 32 位随机口令并仅在当前终端显示。
- 可通过 `Authentication:InitialAdministratorUsername` 与 `Authentication:InitialAdministratorPassword` 配置自定义账号和口令。发布版自定义口令至少 16 个字符，本地 `Development` 也允许恰好 6 位纯数字。环境变量对应 `Authentication__InitialAdministratorUsername` 与 `Authentication__InitialAdministratorPassword`。
- 已有用户但没有可用管理员时，需要显式提供尚未使用的初始化账号与口令。升级和重启继续使用原来的账号和密码。
- `/api/v1/auth/register` 固定返回 403，前端 `/register` 重定向至登录页。
- 管理权限取自服务端 `AiUser.Role`，不可由请求参数或前端状态授予。
- 账号去除首尾空白后须为 2–64 个字符，支持中文、字母、数字和混合输入。新增用户、Excel 导入和自定义初始化管理员使用相同的长度限制。
- 用户可选填最长 64 个字符的别名；管理员可按账号或别名搜索。密码重置会重新生成密码哈希并撤销该用户的所有有效登录会话。

## 项目可见性

普通用户与代码项目通过 `ai_user_code_project` 多对多表关联；管理员拥有全部未删除项目。项目范围在两个边界生效：

1. `GET /api/v1/code-repositories/projects` 只返回该用户可选项目；
2. 创建或更新会话、保存项目偏好时再次验证项目访问权，且代码库名称必须属于当前项目，防止绕过前端直接提交项目 ID 或代码库名称。

## 管理 API

| API | 用途 |
| --- | --- |
| `GET/POST /api/v1/admin/users` | 查询与创建用户 |
| `PUT /api/v1/admin/users/{id}/alias` | 设置或清空用户别名 |
| `POST /api/v1/admin/users/{id}/reset-password` | 重置密码并使旧会话失效 |
| `PUT /api/v1/admin/users/{id}/projects` | 替换普通用户的项目授权 |
| `GET /api/v1/admin/sessions` | 按用户筛选并查看会话摘要 |
| `GET /api/v1/admin/users/{id}/sessions/{sessionId}` | 只读会话消息 |
| `GET /api/v1/admin/usage` | 根据 day/week/month/year 与用户筛选聚合使用量 |

所有上述接口在控制器和服务层都会检查 `IsAdministrator`。使用量基于 `ai_usage_record` 的追加账本，第三方代理未提供 usage 时仍保留估算标记供后续适配器替换。
