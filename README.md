# Pi QQ Link

> GitHub 仓库与 npm 包统一使用 `pi-qq-link`。当前版本：`1.5.6`。

让本机 [Pi](https://pi.dev) 通过 **QQ 群聊（@机器人）和单聊** 收发消息的本地桥接。QQ 连接运行在独立后台守护进程中，不需要保持 Pi 终端打开。

## 功能

- 官方 Access Token + WebSocket，支持群 @ 消息、群全量消息、C2C 单聊、引用消息和按钮交互。
- 群全量模式可仅 @ 回复并保存最近群上下文，也可切换为全量回复；支持读取未 @ 的群文件。
- 群机器人加入/退出、主动消息开关、接收范围、管理员权限和成员角色事件记录；群成员事件可选订阅。
- 群附件首次读取后缓存到 NAS，支持 TTL 和容量上限，避免 QQ 文件 URL 过期后重复读取失败。
- 官方群管理 API 覆盖群信息、公告、机器人状态、成员查询、撤回成员消息、移除成员、黑名单、禁言、入群申请与自动审批策略；破坏性操作会通过 QQ 发起用户二次确认。
- 按官方限制执行主动消息、被动回复次数、撤回和群管理接口频控。
- 原生引用回复、QQ 素材管理、图文卡片、Markdown 图片校验、@用户和受控 @全体成员。
- 按钮、快捷菜单、消息反馈、清空会话等互动事件。
- 按钮凭证跨重启保留；按钮异常时可回复选项文字或编号。
- 流式失败后会尝试撤回可撤回的消息；UUID 流式 ID 不会调用撤回接口，撤回失败则先提示更正并使用纯文本完整回复，避免原始 Markdown 符号和接口失败告警。
- API 全局限频、429/流式限流退避和流式失败降级。
- 每个“场景 + 会话 + 用户”独立持久化 Pi 会话，支持去重、排队、崩溃续发和空闲释放。
- Markdown 回复、输入中状态、长任务进度提示和完整分段回复；默认非流式，可用 `/stream on` 手动开启官方流式。
- 流式回复等待首个真实内容后再开始，分片按至少 120 字符/600ms 合并；结束片瞬态失败会重试一次。
- 图片视觉输入、中文 OCR、语音识别、视频转写与多帧分析；无文字层 PDF 自动转为页面视觉输入。
- 图片、视频、语音、文件发送，支持最大 200 MB 分片上传。
- Edge TTS 语音回复。
- 一次性、每日、每周、每月和自定义周期任务，支持暂停、恢复、截止和错过策略。
- QQ 表单：按钮单选、多选、文字格式校验和自定义超时。
- 全局会话搜索、机器人消息撤回。
- 用户/群工具白名单、全局禁用工具和危险 Bash 命令确认。
- 结构化、脱敏日志和端到端冒烟测试。
- 统一任务状态、进度消息串行发送、超时前预警和 `/new` 自动停止当前生成。
- 任务/表单/互动状态持久化，WebSocket 心跳与 READY 超时检测，任务无进展看门狗和子进程树清理，QQ 远端默认禁用子代理工具。
- 会话工具始终使用当前消息上下文；被动回复 ID 失效时自动兜底为主动消息。
- 私聊中可用 `qq_send_group` 主动把文本、总结或报告发送到白名单 QQ 群；`qq_send_group_file`、`qq_send_group_media`、`qq_send_group_card` 支持文件、图片/音视频和图文卡片。单群默认选择，多群必须指定 `groupOpenid`。
- 官方群信息、公告、机器人群内状态、成员列表/成员信息只读工具；群管理工具支持撤回成员消息、移除成员、黑名单、禁言和入群审批，默认关闭并要求二次确认。
- 支持 HTTPS URL 富媒体上传；被动回复达到官方次数上限后自动降级为主动消息。
- 全 API 熔断、Token/费用统计、安全审计和真机回归矩阵。
- 内容感知排版：auto/mobile/desktop/text/markdown，可通过 `/layout` 切换；单聊默认 Markdown，群聊默认 desktop。

## 一条命令安装

要求：macOS、Linux 或 Windows，Node.js 22.19+、Pi、Git。macOS 使用 Homebrew；Linux 使用系统包管理器；Windows 可选 winget。

```bash
npx --yes --package=pi-qq-link@latest pi-qq-link
```

安装器会：

1. 按平台检查并安装媒体依赖。
2. 创建 `~/.pi/agent/qq/venv` 并安装 `pilk`、`edge-tts`；Linux/Windows 额外安装 `openai-whisper`。
3. 下载中文 OCR 语言包并预下载 Whisper `small` 模型。
4. 安装 Pi 包 `pi-qq-link`。
5. 交互式填写 AppID、AppSecret 和授权 OpenID。
6. 写入 `~/.pi/agent/qq/config.json`，权限 `0600`。
7. 创建 `~/.pi/agent/qq/bin/qqctl`（Windows 为 `qqctl.cmd`）。
8. 按平台安装后台：macOS LaunchAgent、Linux systemd 用户服务、Windows 登录启动项。

Linux 依赖通过 apt-get、dnf、pacman 或 zypper 安装，必要时使用 sudo。Windows 使用 winget 安装 FFmpeg 和 Tesseract；未安装 winget 时可先使用文本聊天，再手动补齐媒体依赖。Whisper 在 Linux/Windows 安装到项目 Python venv。

如果系统没有可用的用户级服务管理器，可设置 `PI_QQ_SKIP_AUTOSTART=1`，仅启动当前后台进程。

已有配置默认保留，不会覆盖。非交互环境可使用 `--yes` 和环境变量。

## 高级安装

只安装 Pi 扩展，不安装系统依赖：

```bash
pi install npm:pi-qq-link@1.4.6
```

从 Git Tag 安装：

```bash
pi install git:github.com/JammingLee/pi-qq-link@v1.4.6
```

从源码开发：

```bash
git clone https://github.com/JammingLee/pi-qq-link.git
cd pi-qq-link
npm install --ignore-scripts
npm run check
npm test
```

完整依赖安装：

```bash
node scripts/install.mjs setup
```

## QQ 开放平台配置

1. 在 QQ 开放平台创建机器人，获取 AppID 和 AppSecret。
2. 开通群聊和 C2C 消息权限。
3. 订阅 `GROUP_AND_C2C_EVENT (1 << 25)`。
4. 按钮交互订阅 `INTERACTION_CREATE`，桥接会自动请求 `INTERACTION (1 << 26)` intent。
5. 群主动消息需要在群机器人资料卡中打开“机器人主动在群聊内发言”。
6. 如需接收未 @ 的群消息，群主需把“机器人可获取的群聊消息范围”设为“获取群内全部消息”；桥接默认仍只回复 @ 消息，并保存群上下文。
7. 群成员事件 intent 可能需额外权限，默认不订阅；确认获权后再设置 `groupMemberEvents=true`。
8. 把授权用户和群 OpenID 写入白名单。

未授权消息不会交给模型；本地 Pi 会显示 OpenID 和授权命令。

## 平台后台

| 平台 | 后台方式 | 安装位置 |
| --- | --- | --- |
| macOS | LaunchAgent | `~/Library/LaunchAgents/ai.pi.qq.plist` |
| Linux | systemd 用户服务 | `~/.config/systemd/user/pi-qq-link.service` |
| Windows | 用户登录启动项 + 独立 Supervisor | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\pi-qq-link.cmd` |

Linux 用户服务随用户登录启动；无人值守服务器可额外执行 `loginctl enable-linger "$USER"`。Windows 方案不需要管理员权限，但只在用户登录后运行，不注册为系统服务。

```bash
# macOS / Linux
~/.pi/agent/qq/bin/qqctl status
~/.pi/agent/qq/bin/qqctl restart

# Windows PowerShell
& "$env:USERPROFILE\.pi\agent\qq\bin\qqctl.cmd" status
& "$env:USERPROFILE\.pi\agent\qq\bin\qqctl.cmd" restart
```

## 配置

配置文件：`~/.pi/agent/qq/config.json`，权限 `0600`。

```json
{
  "appId": "YOUR_QQ_BOT_APP_ID",
  "appSecret": "YOUR_QQ_BOT_APP_SECRET",
  "sandbox": true,
  "autoStart": true,
  "allowedUserOpenids": [],
  "allowedGroupOpenids": [],
  "allowedTools": ["read", "grep", "find", "ls"],
  "workspace": "/absolute/path/to/pi-qq-workspace",
  "promptTimeoutSec": 300,
  "watchdogSec": 120,
  "progressNotifySec": 60,
  "maxQueuedMessages": 5,
  "maxReplyChunks": 3,
  "replyFormat": "markdown",
  "replyLayout": "auto",
  "streamReplies": false,
  "quickActions": false,
  "userTools": {},
  "groupTools": {},
  "denyTools": [],
  "dangerousConfirm": true,
  "quoteReplies": false,
  "verifyMarkdownImages": true,
  "allowMentionAll": false,
  "groupReplyMode": "mention",
  "groupContextEnabled": false,
  "groupContextLimit": 30,
  "groupMemberEvents": false,
  "groupAdminTools": false,
  "groupPassiveReplyLimit": 5,
  "groupAttachmentCacheEnabled": true,
  "groupAttachmentCacheTtlSec": 86400,
  "groupAttachmentCacheMaxMb": 512,
  "scenes": {
    "c2c": {
      "streamReplies": false,
      "replyLayout": "markdown",
      "progressNotifySec": 60,
      "maxReplyChunks": 3,
      "quickActions": false
    },
    "group": {
      "streamReplies": false,
      "replyLayout": "desktop",
      "progressNotifySec": 60,
      "maxReplyChunks": 2,
      "quickActions": false
    }
  }
}
```

环境变量优先于配置文件：

```bash
export QQ_BOT_APP_ID='...'
export QQ_BOT_APP_SECRET='...'
export QQ_ALLOWED_USER_OPENIDS='["openid1"]'
export QQ_ALLOWED_GROUP_OPENIDS='["group_openid1"]'
```

不要把 AppSecret 提交到 Git。

## 安全说明

默认只开放 `read/grep/find/ls`。`bash/edit/write`、联网工具和全局扩展会让远端用户诱导模型读取或修改工作区、执行命令。

建议：

- 只授权可信用户和群。
- 使用 `userTools`、`groupTools` 按会话限制工具。
- 使用 `denyTools` 全局禁用高风险工具。
- 保持 `dangerousConfirm: true`。
- 定期检查白名单和日志。
- AppSecret 泄露后立即在 QQ 开放平台轮换。

## QQ 聊天命令

| 命令 | 作用 |
| --- | --- |
| `/new` | 停止当前生成并新建 Pi 会话 |
| `/name [名称]` | 查看或设置当前会话名称 |
| `/resume` | 每页 4 条显示历史会话，优先展示 `/name` 名称，带上一页/下一页 |
| `/resume page <页号>` | 翻到指定页 |
| `/resume <编号>` | 恢复会话 |
| `/search [关键词]` | 搜索历史会话；无参数列出最近会话 |
| `/model` | 查看 / 切换模型 |
| `/thinking` | 查看 / 切换思考强度 |
| `/workspace` | 查看 / 切换工作区 |
| `/status` | 查看后台、模型、上下文和生成状态 |
| `/usage` | 查看会话 Token、工具调用和累计费用 |
| `/stream on\|off\|status` | 开关官方实验性流式回复（仅私聊） |
| `/layout auto\|mobile\|desktop\|text\|markdown` | 切换内容感知排版（仅私聊） |
| `/stop` | 停止当前生成 |
| `/actions` | 显示继续、停止、新会话、状态按钮 |
| `/form [邮箱\|手机号\|数字]` | 打开校验表单 |
| `/remind` | 查看定时任务 |
| `/remind <时间> <内容>` | 创建提醒 |
| `/remind pause\|resume\|cancel <编号>` | 暂停、恢复或取消任务 |
| `/group` | 查看群状态、基本信息、公告或成员列表 |
| `/recall [消息ID]` | 撤回机器人消息；群管理中撤回成员消息需 `/recall confirm <消息ID>` 且已开启管理工具 |
| `/config` | 查看或修改运行时配置，仅私聊 |
| `/commands` | 查看完整命令 |
| `/skills` | 查看继承的共享技能 |
| `/prompts` | 刷新并列出 Pi Prompt Templates |
| `/模板名 [参数]` | 执行对应的 Pi Prompt Template，如 `/stepfun` |
| `/logs [行数]` | 查看最近日志 |

### Pi Prompt Templates

QQ 会话会继承 Pi 的用户级、项目级和包内 Prompt Templates。模板文件名就是命令名，例如 `~/.pi/agent/prompts/stepfun.md` 可通过 `/stepfun` 调用。

- 桥接内置命令优先；同名模板不会覆盖 `/new`、`/status` 等命令。
- 支持 Pi 的参数语法：`$1`、`$@`、`$ARGUMENTS`、`${1:-默认值}` 和 `${@:N:L}`。
- 参数支持引号；命令名区分大小写，与 Pi 一致。
- 新增加的模板会自动发现，无需重启后台。修改已有模板后，先发送 `/prompts` 刷新，再调用。
- 模板展开后仍经过 QQ 的白名单、工具策略、危险命令确认和日志流程。
- 项目模板遵循 Pi 的项目信任设置，不会绕过项目信任。

示例：

```text
/prompts
/stepfun
/review "API compatibility"
```

## Pi 终端命令

```text
/qq status
/qq start
/qq stop
/qq restart
/qq install
/qq uninstall
/qq logs
/qq doctor
/qq allow-user <user_openid>
/qq deny-user <user_openid>
/qq allow-group <group_openid>
/qq deny-group <group_openid>
/qq sandbox on|off
/qq autostart on|off
```

终端管理脚本：

```bash
~/.pi/agent/qq/bin/qqctl status
~/.pi/agent/qq/bin/qqctl doctor
~/.pi/agent/qq/bin/qqctl nonstream
~/.pi/agent/qq/bin/qqctl restart
```

## 更新

```bash
PI_QQ_COMMAND=update npx --yes --package=pi-qq-link@latest pi-qq-link
```

更新会保留现有配置、重新检查依赖、安装最新 Pi 包并重启后台。`1.4.8` 起更新时会自动把旧版显式开启的流式配置迁移为非流式，并保留备份；也可随时运行 `qqctl nonstream` 手动关闭。

固定版本：

```bash
pi install npm:pi-qq-link@1.4.6
```

## 卸载

```bash
~/.pi/agent/qq/bin/qqctl uninstall
pi remove npm:pi-qq-link
```

如需删除本地数据：

```bash
rm -rf ~/.pi/agent/qq
```

该命令会删除配置、凭证、会话映射、提醒、日志、venv 和 OCR 数据，请先备份。

## 依赖

一键安装器会管理以下依赖：

- FFmpeg / FFprobe
- OpenAI Whisper `small`
- Tesseract + `chi_sim`
- Poppler（`pdftotext` / `pdftoppm`）
- OpenCORE AMR（macOS Homebrew）
- Python venv：`pilk`、`edge-tts`，Linux/Windows 额外安装 `openai-whisper`

基础 QQ 文本连接不依赖这些工具；缺少媒体依赖时对应功能会降级或给出明确错误。

## 客户端格式差异

QQ Markdown 由客户端本地渲染。手机 QQ 通常支持加粗、斜体和图片；桌面 QQ 不同版本可能只显示纯文本或原始符号。桥接会转换不支持的语法，但无法控制客户端渲染能力。

## 开发与验证

```bash
npm run check
npm test
npm run test:e2e
node scripts/check-sensitive.mjs
node scripts/check-package.mjs
```

CI 模式：

```bash
npm run test:e2e -- --ci
```

## 目录与日志

```text
~/.pi/agent/qq/
├── config.json
├── runtime.json
├── state.json
├── reminders.json
├── gateway.json
├── buttons.json
├── venv/
├── tessdata/
├── files/
├── logs/
└── bin/qqctl              # Windows: qqctl.cmd
```

Linux 服务日志位于 `~/.pi/agent/qq/logs/systemd.log` 和 `systemd.error.log`；也可运行 `journalctl --user -u pi-qq-link -n 100`。

Pi 会话保存在 `~/.pi/agent/sessions/`。

## 许可证

GPL-3.0，见 [LICENSE](LICENSE)。
