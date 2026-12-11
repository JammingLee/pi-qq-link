# 安装

## 一键安装

要求：macOS、Linux 或 Windows，Node.js 22.19+、Pi、Git。

```bash
npx --yes --package=pi-qq-link@latest pi-qq-link
```

安装器会按平台准备依赖、创建 Python venv、下载 OCR 语言包和 Whisper 模型、安装 Pi 包、交互式写入配置、创建 `qqctl` 并启动后台。

| 平台 | 系统依赖 | 后台方式 |
| --- | --- | --- |
| macOS | Homebrew：FFmpeg、Whisper、Tesseract、OpenCORE AMR | LaunchAgent |
| Linux | apt-get、dnf、pacman 或 zypper：FFmpeg、Poppler、Tesseract、Python venv | systemd 用户服务 |
| Windows | 可选 winget：FFmpeg、Tesseract；Whisper 安装到 Python venv | 用户登录启动项 + 独立 Supervisor |

Linux 安装系统包时可能调用 sudo。Windows 未安装 winget 或媒体依赖安装失败时，基础文本聊天仍可使用；媒体功能需手动补齐依赖。Windows 刚安装 FFmpeg/Tesseract 后请打开新终端，让 PATH 生效。

## 非交互安装

```bash
QQ_BOT_APP_ID='...' \
QQ_BOT_APP_SECRET='...' \
QQ_ALLOWED_USER_OPENIDS='["openid"]' \
QQ_ALLOWED_GROUP_OPENIDS='["group"]' \
npx --yes --package=pi-qq-link@latest pi-qq-link --yes
```

已有配置在 `--yes` 模式下默认保留。

可选环境变量：

- `PI_QQ_SKIP_SYSTEM_DEPS=1`：跳过系统包安装。
- `PI_QQ_SKIP_AUTOSTART=1`：不安装登录启动项，只启动当前后台。
- `PI_QQ_SKIP_START=1`：安装或更新时不启动/重启后台。

## 仅安装 Pi 包

```bash
pi install npm:pi-qq-link@1.3.0
```

此方式不会安装 FFmpeg、Whisper、Tesseract、Poppler 或 Python 依赖。可随后运行：

```bash
PI_QQ_COMMAND=setup npx --yes --package=pi-qq-link@latest pi-qq-link
```

## 从源码安装

```bash
git clone https://github.com/JammingLee/pi-qq-link.git
cd pi-qq-link
npm install --ignore-scripts
npm run check
npm test
npm run build
node scripts/install.mjs setup
PI_QQ_PACKAGE_SOURCE="$PWD" node scripts/install.mjs install
```

## 验证

macOS / Linux：

```bash
~/.pi/agent/qq/bin/qqctl doctor
~/.pi/agent/qq/bin/qqctl status
```

Windows PowerShell：

```powershell
& "$env:USERPROFILE\.pi\agent\qq\bin\qqctl.cmd" doctor
& "$env:USERPROFILE\.pi\agent\qq\bin\qqctl.cmd" status
```

`status` 应最终显示 `state: connected` 和 `gateway.qq.ready: true`。Linux 用户服务需要登录会话中的 systemd user manager；无人值守服务器可执行 `loginctl enable-linger "$USER"`。Windows 登录启动项不需要管理员权限，但只在用户登录后运行。
