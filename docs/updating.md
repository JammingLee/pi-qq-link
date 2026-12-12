# 更新

## 推荐方式

```bash
PI_QQ_COMMAND=update npx --yes --package=pi-qq-link@latest pi-qq-link
```

更新流程：

1. 按平台检查 Homebrew、Linux 系统包或 Windows winget 依赖。
2. 检查项目 venv、OCR 语言包和 Whisper 模型。
3. 安装最新 `pi-qq-link` Pi 包。
4. 保留现有 `config.json`、会话、提醒和日志。
5. 重启 QQ 后台。

`1.4.7` 起默认使用非流式稳定方案：Markdown 排版、输入中状态、长任务进度和完整分段回复；只有发送 `/stream on` 或显式配置 `streamReplies=true` 才开启官方流式。新增 `watchdogSec`（默认 120 秒），旧配置无需迁移；需要更快中止停滞任务时，可在 `config.json` 或私聊 `/config watchdogSec 60` 中调整。重启后 `task-journal.json` 中未完成任务会标记为中断，不会自动重放工具副作用。

`1.4.8` 修复会话复用导致文件/媒体工具使用旧消息 ID 的问题；被动回复 ID 失效或过期时，文本、富媒体和图文卡片会自动兜底为主动消息；超过 5 分钟的定时任务不再重启补发。

`1.4.9` 增加 npm OIDC 可信发布、NAS 非流式配置自动迁移与 `qqctl nonstream`、断线/重启恢复通知、真机回归脚本。

## 固定版本

```bash
pi install npm:pi-qq-link@1.4.10
```

Git Tag：

```bash
pi install git:github.com/JammingLee/pi-qq-link@v1.4.10
```

Pi 对 Git Tag 和精确 npm 版本使用固定引用。升级时需要显式安装新版本。

## 维护者发布流程

1. 更新代码和测试。
2. 更新 `CHANGELOG.md`。
3. 运行：

```bash
npm run check
npm test
npm run test:e2e -- --ci
node scripts/check-sensitive.mjs
node scripts/check-package.mjs
```

CI 在 macOS、Linux 和 Windows 三个平台运行类型检查、单元测试、端到端 CI 冒烟和发布内容检查。

4. 执行 `npm version patch|minor|major`。
5. 提交并推送 Tag：`git push --follow-tags`。
6. GitHub Actions 创建 Release 并使用 npm provenance 发布包。
