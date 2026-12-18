# QQ 群聊官方能力审计

> 核对日期：2026-12-18。仅以 QQ 机器人官方文档为准；接口是否存在与当前机器人是否获权需分开判断。

## 已实现

- `GROUP_AT_MESSAGE_CREATE` 群 @ 消息、C2C 私聊、引用消息、附件下载。
- 文本、Markdown、富媒体（图片/视频/语音/文件）、图文卡片、内嵌键盘。
- 群 @用户、受控 @全体成员、机器人消息撤回。
- 按钮、快捷菜单、消息反馈、清空会话等互动事件。
- OCR、语音转写、视频多帧理解、Office/PDF/TXT 解析。
- 定时提醒、表单、限频、熔断、持久化与崩溃续发。
- 私聊主动发送文本、文件、媒体、卡片到白名单群。

## 官方能力缺口

| 优先级 | 能力 | 官方要求 | 计划 |
| --- | --- | --- | --- |
| P0 | `GROUP_MESSAGE_CREATE` 群全量消息 | 群主允许“获取群内全部消息” | 增加全量接收、回复策略与群上下文 |
| P0 | 群机器人加入/退出、主动消息开关、接收范围、管理员权限、角色变更事件 | `GROUP_AND_C2C_EVENT` | 记录状态并通知所有者 |
| P0 | 群成员加入/退出事件 | `GROUP_MEMBER_EVENT (1<<24)`，可能需额外权限 | 可选开启，避免未获权时断线 |
| P0 | 被动回复次数预算 | 群消息 60 分钟内最多 5 次；管理员 50 次 | 超预算自动降级为主动消息 |
| P1 | 群基本信息、公告列表、机器人群内状态 | 部分接口仅白名单机器人，错误码 11253 | 增加只读工具与 `/group` 命令 |
| P1 | 群成员列表、成员信息 | 正在内邀，错误码 11253 | 增加只读工具，权限不足时明确报错 |
| P1 | 撤回其他成员消息 | 机器人是群管理员且获 `recall_others_message` 授权 | 增加受控撤回，默认要求确认 |
| P1 | 入站 `mentions`、`ark_data`、语音 `asr_refer_text`/`voice_wav_url` | 官方事件字段 | 入 prompt 时保留结构化信息 |
| P1 | URL 富媒体上传 | 官方支持 URL 上传 | 增加 URL 图片/媒体发送 |
| P2 | 移除成员、黑名单、禁言、入群审批 | 群管理员 + 对应授权 | 管理工具默认关闭，显式开启并二次确认 |
| P2 | 自定义菜单、指令面板 | 官方接口 | 非群聊核心，暂不纳入本轮 |

## 本轮实现结果（2026-12-18）

- 已实现全量群消息接收、`mention/all` 回复策略、群上下文与按附件 ID 读取。
- 已实现群机器人状态/权限/角色事件记录；群成员事件 intent 可选开启。
- 已实现群信息、公告、机器人群内状态、成员列表/成员信息只读工具。
- 已实现撤回成员消息、移除成员、黑名单、禁言、入群申请查询/审批；`groupAdminTools` 默认关闭，破坏性操作要求 `confirmed=true`。
- 已实现 HTTPS URL 富媒体上传、入站 mentions/ark/ASR 元数据、官方被动回复次数预算。
- 自动审批策略、自定义菜单和指令面板未纳入本轮；前两者属于高级群管理，后两者不属于群聊核心。

## 权限与安全边界

- 全量消息、主动消息、撤回成员消息均由群主/管理员在 QQ 客户端单独授权。
- `11253` 表示应用无接口访问权限，不能通过修改桥接配置绕过。
- `GROUP_MEMBER_EVENT`  intent 可能需平台额外权限；默认不订阅，获权后再开启。
- 移除成员、黑名单、禁言、审批属于 destructive 管理操作，默认关闭，不允许模型静默执行。

## 官方来源

- [消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)
- [群 @ 机器人消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_at_message_create.html)
- [群消息（全量模式）](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html)
- [发送群聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)
- [群聊富媒体上传](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_files.post.html)
- [互动事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/interaction_create.html)
- [接口文档索引](https://bot.q.qq.com/wiki/develop/api-v2/autogen/)
- [QQ Bot 常见问题](https://bot.q.qq.com/wiki/bot_FAQ/)
