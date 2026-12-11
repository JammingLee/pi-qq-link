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

## 固定版本

```bash
pi install npm:pi-qq-link@1.3.3
```

Git Tag：

```bash
pi install git:github.com/JammingLee/pi-qq-link@v1.3.3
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
