# 排障

## QQ 已连接，但第一条消息后后台退出

这是飞书与 QQ 并存时的典型环境变量冲突：

1. QQ 后台继承了飞书守护进程的 `PI_FEISHU_DAEMON=1`。
2. 飞书插件把 QQ 拉起的 Pi RPC 进程误判为重复实例。
3. Pi RPC 主动退出，Supervisor 随后不断重启。

`1.2.0` 已在 Supervisor 和 Pi RPC 两个启动边界清除该变量。升级后执行：

```bash
~/.pi/agent/qq/bin/qqctl restart
```

Windows：

```powershell
& "$env:USERPROFILE\.pi\agent\qq\bin\qqctl.cmd" restart
```

如果仍复发，检查是否有旧版安装副本启动，并确认 `qqctl` 指向 `pi-qq-link@1.2.0` 或更高版本。

## QQ 不回复

1. 运行 `~/.pi/agent/qq/bin/qqctl doctor`。
2. 检查 `config.json` 的 AppID、AppSecret 和白名单。
3. 检查 QQ 开放平台群/C2C 权限和事件订阅。
4. 检查 `gateway.json` 的 `lastError`。
5. 确认消息在 60 分钟被动回复窗口内。

## Linux 后台

```bash
systemctl --user status pi-qq-link
journalctl --user -u pi-qq-link -n 100
~/.pi/agent/qq/bin/qqctl doctor
```

常见情况：

- `systemctl --user` 不可用：请在正常登录会话运行，或设置 `PI_QQ_SKIP_AUTOSTART=1` 后使用 `qqctl start`。
- 无人值守服务器退出登录后停止：执行 `loginctl enable-linger "$USER"`。
- 单元修改后未生效：`systemctl --user daemon-reload`，再执行 `qqctl restart`。

## Windows 后台

- 登录启动项只在此用户登录后运行，不是 Windows 系统服务。
- 停止时使用 `taskkill /PID <supervisorPid> /T /F` 结束完整进程树。
- 刚安装 FFmpeg/Tesseract 后，请重新打开终端，让 PATH 生效。
- 检查启动项：`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\pi-qq-link.cmd`。

## 按钮点击失败或提示过期

`1.5.1` 修正互动事件 ID：ACK 使用 `d.id`，被动回复使用外层事件 `id`，避免 `event_id` 无效。表单仍有效时，即使按钮缓存丢失，也会从按钮数据恢复表单答案。按钮无响应时可直接回复“允许/拒绝”或选项文字；若表单已超时，需重新发起。

## 按钮点击无效

- 确认已订阅 `INTERACTION_CREATE`，并检查 `INTERACTION (1 << 26)` intent。
- 查看 `events.jsonl`：`interaction.received` 表示 QQ 已送达；只有 `interaction.ignored` 表示事件结构或类型不受支持；两者都没有说明点击时 WebSocket 可能处于断开/重连状态。
- 查看 `message.interaction_ack_failed` 和 `message.interaction_reply_failed`。
- `1.2.1` 起按钮凭证会跨重启保留，互动回复优先使用 `event_id`。
- 表单问题支持直接回复选项文字或编号，不再完全依赖按钮回调。
- 按钮一次性且绑定发起会话，重启后旧表单仍需重新发送。

## 语音/视频/OCR 不可用

- 运行 `PI_QQ_COMMAND=setup npx --yes --package=pi-qq-link@latest pi-qq-link`。
- 检查 venv：macOS/Linux 为 `~/.pi/agent/qq/venv/bin/python`，Windows 为 `venv\Scripts\python.exe`。
- 检查 `~/.pi/agent/qq/tessdata/chi_sim.traineddata`。
- 检查 `~/.cache/whisper/small.pt`。
- 查看 `events.jsonl` 的 `attachment.failed`。

## 大文件上传失败

- 文件硬限制 200 MB。
- 5 MB 以内直传，超过使用分片。
- 检查 QQ 当日上传配额。
- 查看 `media.chunk_prepared`、`media.chunk_done`、`media.chunk_merged` 日志。

## 流式回复异常

- 单聊才支持流式。
- 检查 `replyFormat` 是否为 `markdown`。
- 默认非流式；只有手动设置 `streamReplies=true` 或发送 `/stream on` 才启用官方流式。
- 查看 `message.stream_chunk` 和 `message.stream_update_failed` 日志。

## 重启后状态恢复

`1.2.8` 起任务快照、表单元数据和互动去重记录会持久化。`1.4.7` 增加独立任务 journal，记录排队/运行/等待工具/完成/失败/停止以及最近工具名。重启时仍在运行或等待工具的任务会标记为 `interrupted`，不会自动重放 bash、编辑、写文件或发消息等副作用；需要用户重新发起或确认后继续。

## WebSocket 稳定性

`1.2.8` 增加心跳 ACK 超时检测，连续两个心跳周期无 ACK 会主动断开并重连。`1.4.7` 增加 20 秒 READY 超时和连接关闭原因日志，避免 WebSocket 已打开但始终收不到 READY 时永久等待。`1.4.8` 起断线时仍有任务运行，或重启后发现未完成任务，连接恢复后会主动发送状态通知。查看 `connection.identify`、`connection.ready`、`connection.invalid_session`、`connection.heartbeat_timeout`、`connection.closed`、`task.recovery_notice` 日志。

## 私聊文件发送失败

`1.4.8` 修复会话复用导致文件工具使用旧 `msg_id` / `event_id` 的问题。若仍遇到 `40034024`、`40034025` 或 `40034005`，文本、富媒体和图文卡片会自动去掉被动回复上下文，改用主动消息重试一次。查看 `message.active_fallback` 和 `media.send_failed` 日志；主动消息仍受机器人权限、频控和用户设置限制。

## 定时任务发送失败

定时任务使用合成 ID 去重，但该 ID 不是 QQ `msg_id`。`1.4.6` 起定时任务统一走主动消息，不携带合成 `msg_id`，并禁用流式和输入状态接口，避免 `40034024` 以及降级重试重复失败。`1.4.8` 起超过 5 分钟的未完成任务不会在重启后补发，避免旧天气预报或旧报告在数小时后突然推到群聊。

## 会话名称未显示

`/name` 设置的是 Pi 会话名称。`1.4.5` 起 `/resume` 会优先显示该名称；旧版本只显示首条消息摘要，因此看起来像“命名会话消失”。如果仍看不到，确认会话属于当前工作区且在前 10 条最近会话内。

## 群聊分段过多

`1.4.3` 起群聊默认 `maxReplyChunks=2`、`replyLayout=desktop`、`streamReplies=false`，并通过群聊系统提示优先输出一条完整简洁回复。可在 `scenes.group` 中调整；不建议为了少分段而把单条消息撑到未知长度上限。

## 回复排版

`1.4.0` 起默认 `replyLayout=auto`：短句用纯文本，结构化内容用 Markdown，表格转项目符号，代码块转纯文本。`1.4.1` 起 `mobile` 使用移动端友好 Markdown。私聊可用 `/layout mobile|desktop|text|markdown|auto` 手动切换。QQ 不提供可靠客户端类型，因此 mobile/desktop 是手动配置，不是自动识别。

## 官方流式可选开关

`1.3.1` 起可在私聊使用 `/stream on` 开启实验性官方流式，`/stream off` 关闭，`/stream status` 查看状态。`1.4.7` 起默认恢复非流式，优先使用 Markdown、输入中状态、进度提示和完整分段回复；遇到失败会自动降级。

## 健康检查与用量

`qqctl doctor` 现在会输出 `ok/warning/error`，覆盖服务、网关、持久化文件、磁盘、权限、密钥年龄和最近 API 错误。`1.3.3` 起，autostart/systemd 是否安装不再影响运行时健康判定；Docker 或 manual Supervisor 部署只要网关心跳正常即为 `ok`。QQ 内使用 `/usage` 查看会话 Token、工具调用和累计费用。

## API 熔断

`1.3.0` 起 auth、stream、interaction、message 分别计数，连续失败会临时打开熔断。查看 `api.circuit_open` 日志。

## 任务状态与超时恢复

`1.2.9` 起首次进度提示在 30 秒，后续默认每 60 秒一次，减少长任务中的重复打扰。

`1.4.7` 增加无进展看门狗：模型文本输出或工具执行进展连续停滞达到 `watchdogSec`（默认 120 秒）即失败，不依赖总超时。查看 `task.watchdog_triggered`。`/stop` 在普通队列之前处理，最多等待 3 秒后清理工具后代进程；`/new` 会先停止旧任务。进度和超时预警在模型完成后会取消尚未发送的队列任务，并等待已开始的进度消息发完再发送最终回复，避免最终答案之后又出现“仍在处理中”。

`1.2.7` 起每个会话统一维护任务状态，进度、更正和最终回复按顺序发送。进度提示包含已用时间，并在超时前 30 秒预警。超时后可发送任意消息继续，或使用 `/new`；`/new` 会自动停止当前生成。

## 引用回复过多

`1.2.6` 起默认 `quoteReplies=false`，不再对每条消息自动引用。开启后也只对用户显式引用的消息使用 `ref_msg_idx`。

## 稳定回复配置

`1.2.5` 起提供输入中状态、进度提示和完整分段回复作为流式失败降级方案；Markdown 仍为默认格式。Markdown 发送遇到明确 HTTP 400 错误时会自动重发纯文本。

## 流式回复不稳定

`1.2.3` 起等待首个真实内容后再开启流式，分片至少间隔 600ms 且累计 120 字符，结束片瞬态失败重试一次。这样可减少 QQ 流式会话过早创建和请求过密的问题。

`1.2.4` 起不会用 UUID 流式 ID 调用撤回接口，也不会重试失败的撤回；连续撤回失败会临时熔断 10 分钟。如果无法撤回，先发送“上一条流式回复不完整，请以下一条完整回复为准”，再以纯文本发送完整分段回复，避免出现 `**`、反引号等原始符号和“接口调用失败次数过多”告警。连续流式失败会临时关闭流式 10 分钟。

排查时查看 `events.jsonl`：

- `message.stream_failed`：包含 HTTP 状态、QQ 错误码、错误消息和 trace ID。
- `message.stream_recall_failed`：不完整流式消息撤回失败。
- `message.stream_notice_failed`：更正提示发送失败。
- `message.stream_completed`：流式正常结束。

## 后台重启

```bash
~/.pi/agent/qq/bin/qqctl restart
~/.pi/agent/qq/bin/qqctl status
```

## 获取帮助

提交 Issue 时请包含操作系统、Node、Pi、`pi-qq-link` 版本、QQ 客户端平台和脱敏日志。不要包含 AppSecret、Token、OpenID 或私聊内容。
