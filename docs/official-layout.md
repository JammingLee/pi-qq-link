# QQ 官方文档核对：排版与流式

核对日期：2026-12-11

## 结论

- QQ 官方 Markdown 支持标题、加粗、斜体、删除线、链接、图片、有序/无序列表、列表嵌套、引用和分割线。
- 官方没有承诺表格和代码块渲染，因此项目把表格转为项目符号、把代码块转为纯文本是合理降级。
- 单聊和群聊事件均没有可靠的手机端/桌面端字段，因此无法自动识别客户端；`mobile`/`desktop` 作为手动配置是正确边界。
- 移动端使用基础 Markdown 比纯文本更美观，`1.4.1` 起 `mobile` 已改为移动端友好 Markdown。
- 官方流式仅支持单聊，`content_type` 可为 `text` 或 `markdown`，`index` 必须递增，结束状态为 `10`。
- 官方流式错误码只列出 `40007`、`50001`、`50002`；线上出现的 `40111001`、`40113004` 属于未在当前文档列出的平台错误，因此保留快速降级和熔断。
- 官方互动文档明确：只有 type 11/12 需要 PUT ACK，其他类型无需回应。`1.4.2` 已按此收敛。

## 官方来源

- Markdown：https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/markdown.html
- 单聊消息事件：https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html
- 互动事件：https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/interaction_create.html
- 流式发送：https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_stream_messages.post.html
- 素材管理：https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.html
