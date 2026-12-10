# 安装

## 一键安装

要求：macOS、Node.js 22.19+、Pi、Git、Homebrew。

```bash
npx --yes --package=pi-qq-link@latest pi-qq-link -- --install
```

安装器会安装 Homebrew 依赖、创建 Python venv、下载 OCR 语言包和 Whisper 模型、安装 Pi 包、交互式写入配置、创建 `qqctl`、安装 LaunchAgent 并启动后台。

如果尚未安装 Homebrew，请先访问 https://brew.sh 安装，再重试。

## 非交互安装

```bash
QQ_BOT_APP_ID='...' \
QQ_BOT_APP_SECRET='...' \
QQ_ALLOWED_USER_OPENIDS='["openid"]' \
QQ_ALLOWED_GROUP_OPENIDS='["group"]' \
npx --yes --package=pi-qq-link@latest pi-qq-link -- --install --yes
```

已有配置在 `--yes` 模式下默认保留。

## 仅安装 Pi 包

```bash
pi install npm:pi-qq-link@1.0.0
```

此方式不会安装 FFmpeg、Whisper、Tesseract 或 Python 依赖。可随后运行：

```bash
npx --yes --package=pi-qq-link@latest pi-qq-link -- --setup
```

## 从源码安装

```bash
git clone https://github.com/JammingLee/pi-qq-link.git
cd pi-qq-link
npm install --ignore-scripts
node scripts/install.mjs setup
PI_QQ_PACKAGE_SOURCE="$PWD" node scripts/install.mjs install
```

## 验证

```bash
~/.pi/agent/qq/bin/qqctl doctor
~/.pi/agent/qq/bin/qqctl status
```

`status` 应显示 `state: connected` 和 `gateway.qq.ready: true`。
