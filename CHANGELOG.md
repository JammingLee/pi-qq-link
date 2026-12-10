# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.2] - 2026-12-10

### Fixed

- Retry recalling incomplete stream messages and log recall failures instead of failing silently.
- Send a clear correction notice when an incomplete stream cannot be removed before the full fallback answer.
- Send the fallback answer as plain text so raw Markdown symbols are not shown after a stream failure.
- Temporarily disable single-chat streaming after repeated stream failures to avoid duplicate partial answers.
- Include QQ stream error messages and trace IDs in structured logs.

## [1.2.1] - 2026-12-10

### Fixed

- Persist button nonces across bridge restarts so valid button clicks are not lost.
- Bind button permissions to the originating QQ user and tolerate interaction envelopes without a duplicate payload ID.
- Acknowledge every interaction immediately without waiting behind the general API rate limiter.
- Use `event_id` for interaction replies even when the inbound object also carries a message ID.
- Let form questions be answered by option text or number when button callbacks do not arrive.
- Log received and ignored interaction events for faster diagnosis of client-side callback failures.

## [1.2.0] - 2026-12-10

### Added

- Linux user-level systemd service installation, autostart, status, restart and removal.
- Windows login-startup integration and detached background supervision without administrator privileges.
- Cross-platform dependency paths for Python venv, FFmpeg, Whisper, Tesseract and Poppler.
- Platform-aware `qqctl doctor` output and Windows `qqctl.cmd` wrapper.
- CI coverage on macOS, Linux and Windows.

### Fixed

- Strip the inherited `PI_FEISHU_DAEMON` singleton marker before launching the Supervisor and Pi RPC process, preventing Feishu from terminating QQ after the first message.
- Accept Windows absolute paths when changing the QQ workspace.
- Use platform-specific Python and PDF executables for attachment processing.
- Start and stop the bridge through the active systemd service instead of fighting its restart policy.

## [1.1.0] - 2026-12-10

### Added

- Native quoted replies using `message_reference`.
- QQ material management with `qqbot-media://` Markdown images.
- Tuwen card messages (`msg_type=8`) and `qq_send_card` tool.
- Markdown image verification with `force_verify_image_resource`.
- Native @user and controlled @everyone mentions.
- Shortcut menu, message feedback and clear-session interaction events.
- API rate limiting, 429/stream-limit backoff and stream-to-chunk fallback.

## [1.0.6] - 2026-12-10

### Fixed

- Honor `PI_QQ_SKIP_START=1` during updates so clean-environment verification does not restart the daemon.

## [1.0.5] - 2026-12-10

### Fixed

- Default `npx` invocation to install; use `PI_QQ_COMMAND=update|setup|doctor` for other modes.
- Document the shortest verified one-command install and update syntax.

## [1.0.4] - 2026-12-10

### Fixed

- Use the verified npx syntax with an explicit package and `--` separator: `npx --yes --package=pi-qq-link@latest pi-qq-link -- install`.

## [1.0.3] - 2026-12-10

### Fixed

- Document the reliable explicit-package `npx` syntax: `npx --yes --package=pi-qq-link@latest pi-qq-link -- --install`.

## [1.0.2] - 2026-12-10

### Fixed

- Use flag-style `npx` commands (`--install`, `--update`, `--setup`) to avoid npm interpreting `install` as its own subcommand.

## [1.0.1] - 2026-12-10

### Fixed

- Publish compiled JavaScript in `dist/` so the npm package works under Node's `node_modules` type-stripping restrictions.
- Use a JavaScript `qqctl.mjs` entry for installed packages.
- Prefer the compiled daemon entry when available.
- Document the required `npx ... -- <command>` separator.

## [1.0.0] - 2026-12-10

### Added

- QQ group and C2C messaging over the official WebSocket API.
- Persistent per-conversation Pi sessions, deduplication, queuing and reply checkpoints.
- Markdown replies, single-chat streaming, typing indicators and skeleton status.
- Inline keyboards for model, thinking level, session selection and quick actions.
- Image vision input, Chinese OCR, speech recognition, video transcription and multi-frame analysis.
- Image, video, voice and file sending with chunked upload support up to 200 MB.
- Edge TTS voice replies.
- One-time and recurring reminders with pause, resume, deadline and missed-run policies.
- QQ forms with button selection, multi-select and text validation.
- Global session search and bot message recall.
- Per-user and per-group tool policies, global tool denylist and dangerous command confirmation.
- Structured, redacted logs and an end-to-end smoke test command.
- One-command installer with Homebrew, Python venv, OCR language data and Whisper model setup.

### Changed

- Package renamed to `pi-qq-link` for npm distribution.
- Pi host dependency moved to `peerDependencies`.
- Runtime dependency paths resolved through a shared dependency module.

### Security

- Secrets and runtime state are stored outside the repository with `0600` permissions.
- Default configuration grants read-only file tools only.
- Dangerous Bash commands require explicit confirmation by default.

[Unreleased]: https://github.com/JammingLee/pi-qq-link/compare/v1.2.2...HEAD
[1.2.2]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.2
[1.2.1]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.1
[1.2.0]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.0
[1.1.0]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.1.0
[1.0.6]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.6
[1.0.5]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.5
[1.0.4]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.4
[1.0.3]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.3
[1.0.2]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.2
[1.0.1]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.1
[1.0.0]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.0.0
