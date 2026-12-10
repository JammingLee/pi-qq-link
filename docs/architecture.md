# 架构

```text
平台后台
  ├─ macOS LaunchAgent (ai.pi.qq)
  ├─ Linux systemd user service (pi-qq-link.service)
  └─ Windows Startup + detached Supervisor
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
- `src/dependencies.ts`：Node、Pi、Python venv、FFmpeg、Whisper、Tesseract、Poppler 路径解析。
- `src/service.ts`：LaunchAgent、systemd 和 Windows 登录启动项。
- `src/control.ts`：跨平台后台启动、停止、重启和健康检查。
- `src/process-env.ts`：清理桥接子进程继承的外部单例标记。
- `src/scheduler.ts`：一次性和周期任务。
- `src/forms.ts`：QQ 按钮和文字表单。

## 数据位置

- 配置：`~/.pi/agent/qq/config.json`
- 运行时覆盖：`~/.pi/agent/qq/runtime.json`
- 会话映射、去重、检查点：`~/.pi/agent/qq/state.json`
- 定时任务：`~/.pi/agent/qq/reminders.json`
- 网关锁：`~/.pi/agent/qq/gateway.json`
- 按钮凭证缓存：`~/.pi/agent/qq/buttons.json`
- 日志：`~/.pi/agent/qq/logs/`
- Pi 会话：`~/.pi/agent/sessions/`

## 进程模型

普通 Pi 终端只作为管理端，不持有 QQ 连接。独立后台通过网关锁保证唯一 owner，支持心跳、崩溃重启和 SIGKILL 孤儿锁回收。

Linux 由 systemd 负责重启 Supervisor；macOS 由 LaunchAgent 负责；Windows 由独立 Supervisor 负责。Windows 停止时使用 `taskkill /T` 结束完整进程树。

## 环境隔离

QQ 启动 Supervisor 和 Pi RPC 前都会删除 `PI_FEISHU_DAEMON`。该变量属于飞书插件的单例保护标记；如果被 QQ 子进程继承，飞书插件会把 QQ 的 Pi 进程误判为重复实例并主动退出。清理不会修改父进程环境。
