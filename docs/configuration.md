# 配置

配置文件位于 `~/.pi/agent/qq/config.json`，权限应为 `0600`。环境变量优先于文件配置。

## 必需项

- `appId`：QQ 机器人 AppID。
- `appSecret`：QQ 机器人 AppSecret。
- `allowedUserOpenids`：授权用户 OpenID 数组。
- `allowedGroupOpenids`：授权群 OpenID 数组。

## 权限与安全

- `allowedTools`：全局工具白名单，默认只读文件工具。
- `userTools`：用户 OpenID 到工具数组的映射。
- `groupTools`：群 OpenID 到工具数组的映射。
- `denyTools`：全局禁用工具。
- `dangerousConfirm`：危险 Bash 命令是否要求用户确认，默认 `true`。
- `quoteReplies`：是否使用原生引用回复，默认 `false`；开启后也只对用户显式引用的消息生效。
- `verifyMarkdownImages`：Markdown 图片转存失败时是否中断发送，默认 `true`。
- `allowMentionAll`：是否允许 @全体成员，默认 `false`；需要机器人是群管理员且每群每天一次。

通配符示例：

```json
{
  "userTools": {
    "USER_OPENID": ["*"]
  },
  "groupTools": {
    "GROUP_OPENID": ["read", "grep", "find", "ls", "qq_ask"]
  }
}
```

## 运行行为

- `sandbox`：是否使用 QQ 沙箱环境。
- `autoStart`：是否安装登录自启动。
- `workspace`：Pi 工作区绝对路径。macOS/Linux 使用 `/...`，Windows 使用 `C:\...`。
- `promptTimeoutSec`：单次生成总超时。
- `watchdogSec`：模型或工具连续无进展超时，默认 120 秒；触发后中止任务并清理工具子进程。
- `progressNotifySec`：首次进度提醒固定为 30 秒，后续按此间隔重复，默认 60 秒；提示包含已用时间，并在超时前 30 秒预警。
- `maxQueuedMessages`：每会话排队上限。
- `maxReplyChunks`：单次回复最大分片数。
- `replyFormat`：`markdown` 或 `text`。
- `replyLayout`：`auto`、`mobile`、`desktop`、`text` 或 `markdown`，默认 `auto`；auto 会根据短文本、结构化内容、表格、代码和长度自动选择。mobile 使用移动端友好 Markdown。
- `scenes.c2c` / `scenes.group`：场景独立配置，支持 `streamReplies`、`replyLayout`、`progressNotifySec`、`maxReplyChunks`、`quickActions`。单聊默认 Markdown；群聊默认最多 2 条、desktop 排版；两者默认都非流式。
- `streamReplies`：官方流式回复，默认 `false`；可用 `/stream on` 手动开启，`/stream off` 关闭。
- `quickActions`：是否每次回复显示快捷按钮，默认 `false`。

## 运行时覆盖

私聊可使用 `/config` 查看和修改。运行时覆盖保存在 `~/.pi/agent/qq/runtime.json`，不会改写 `config.json`。

```text
/config replyFormat text
/config streamReplies false
/config quickActions true
/config userTools {"USER_OPENID":["read"]}
/config clear all
```

## 凭证保护

- 不要把 `config.json`、`runtime.json`、日志或会话文件提交到 Git。
- AppSecret 只保存在本地或环境变量中。
- 泄露后立即在 QQ 开放平台轮换。
