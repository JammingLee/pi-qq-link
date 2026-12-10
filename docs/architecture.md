# 架构

```text
LaunchAgent (ai.pi.qq)
  └─ daemon/supervisor.mjs
      └─ Pi RPC 后台进程
          └─ src/daemon.ts
              ├─ QQ WebSocket
              ├─ 白名单、去重、队列
              ├─ ConversationManager
              │   └─ 每会话 AgentSession + JSONL
              ├─ ReminderScheduler
              ├─ QQFormManager
              └─ 结构化日志
```

## 关键模块

- `src/qq-client.ts`：Token、WebSocket、消息、流式、媒体和分片上传。
- `src/conversation.ts`：会话、工具策略、回复格式、骨架和流式输出。
- `src/attachments.ts`：文档、图片、OCR、语音和视频处理。
- `src/dependencies.ts`：Node、Pi、Python venv、FFmpeg、Whisper、Tesseract 路径解析。
- `src/scheduler.ts`：一次性和周期任务。
- `src/forms.ts`：QQ 按钮和文字表单。
- `src/control.ts`：后台、LaunchAgent 和健康检查。

## 数据位置

- 配置：`~/.pi/agent/qq/config.json`
- 运行时覆盖：`~/.pi/agent/qq/runtime.json`
- 会话映射、去重、检查点：`~/.pi/agent/qq/state.json`
- 定时任务：`~/.pi/agent/qq/reminders.json`
- 网关锁：`~/.pi/agent/qq/gateway.json`
- 日志：`~/.pi/agent/qq/logs/`
- Pi 会话：`~/.pi/agent/sessions/`

## 进程模型

普通 Pi 终端只作为管理端，不持有 QQ 连接。独立后台通过网关锁保证唯一 owner，支持心跳、崩溃重启和 SIGKILL 孤儿锁回收。
