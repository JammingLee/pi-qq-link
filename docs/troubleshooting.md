# 排障

## QQ 不回复

1. 运行 `~/.pi/agent/qq/bin/qqctl doctor`。
2. 检查 `config.json` 的 AppID、AppSecret 和白名单。
3. 检查 QQ 开放平台群/C2C 权限和事件订阅。
4. 检查 `gateway.json` 的 `lastError`。
5. 确认消息在 60 分钟被动回复窗口内。

## 按钮点击无效

- 确认已订阅 `INTERACTION_CREATE`。
- 按钮一次性且绑定发起会话，重启后失效。
- 重新发送 `/model`、`/thinking`、`/resume` 或 `/actions`。

## 语音/视频/OCR 不可用

- 运行 `PI_QQ_COMMAND=setup npx --yes --package=pi-qq-link@latest pi-qq-link`。
- 检查 `~/.pi/agent/qq/venv/bin/python`。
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
- 检查 `streamReplies` 是否为 `true`。
- 查看 `message.stream_chunk` 和 `message.stream_skeleton` 日志。

## 后台重启

```bash
~/.pi/agent/qq/bin/qqctl restart
~/.pi/agent/qq/bin/qqctl status
```

## 获取帮助

提交 Issue 时请包含 macOS、Node、Pi、`pi-qq-link` 版本、QQ 客户端平台和脱敏日志。不要包含 AppSecret、Token、OpenID 或私聊内容。
