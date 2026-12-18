# Changelog

## [Unreleased]

## [1.5.6] - 2026-12-18

- Added `qq_send_group` so authorized private-chat users can proactively send Markdown text, summaries and reports to whitelisted QQ groups. A sole allowed group is selected automatically; multiple groups require an explicit `groupOpenid`.
- Added `qq_send_group_file`, `qq_send_group_media`, `qq_send_group_url_media` and `qq_send_group_card`, reusing the existing QQ send engines for private-chat-to-group delivery.
- Added official full-group message mode, recent group context, group lifecycle/permission events, group info/announcement/bot-state/member tools, URL media upload, passive reply budgets and group administration.
- Completed the official group admin surface with join-approval strategy list/create/update/execute/whitelist/delete APIs and QQ-bound user confirmation for destructive actions.
- Added a persistent group attachment cache with TTL and capacity limits, plus OCR plain-text fallback and image-only PDF page-vision fallback.
- Aligned active group message, recall and group-admin rate limits with official limits; added OCR tessdata fallback and official voice ASR/WAV metadata handling.
- Treat RESUMED as ready and perform a fresh identify after gateway session expiry.
- Persist lease-blocked messages for retry and retain other adapters/TUI leases during QQ cleanup.
- Restore regression tests and CI, including the shared core checkout.


All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.5] - 2026-12-16

### Added

- Added shared cross-bridge session leases and a handoff watcher so WeChat can natively resume QQ-owned Pi sessions without concurrent writes.
- QQ sessions now release their lease on idle disposal, new/resume, and shutdown; dead owners are reclaimed automatically.

## [1.5.4] - 2026-12-12

### Fixed

- Corrected the live-regression progress-cancellation assertion so the full QQ live test can run.

## [1.5.3] - 2026-12-12

### Changed

- Refreshed the Pi development peer to `1.10.0` and Node type definitions to `24.19.5`.

## [1.5.2] - 2026-12-12

### Added

- QQ sessions can invoke Pi Prompt Templates as slash commands, with Pi-compatible argument expansion, built-in command precedence, automatic discovery of newly added templates, and a `/prompts` refresh/list command.

## [1.5.1] - 2026-12-12

### Fixed

- Separated QQ interaction ACK IDs (`d.id`) from passive reply event IDs (envelope `id`) to prevent invalid `event_id` responses.
- Form button answers now recover from button-cache misses while the form is still pending, instead of reporting a generic expired button.

## [1.5.0] - 2026-12-12

### Changed

- Relicensed the project from MIT to GPL-3.0-only.
- Release notes now include the main changes for every GitHub Release and are kept in `CHANGELOG.md` for npm distributions.

## [1.4.10] - 2026-12-12

### Fixed

- Fixed a syntax error in the `qqctl nonstream` command branch.
- Added JavaScript syntax checks for CLI and maintenance scripts to `npm run check`.

## [1.4.9] - 2026-12-12

### Added

- npm Trusted Publishing via GitHub Actions OIDC; releases no longer require `NPM_TOKEN`.
- `qqctl nonstream` and automatic update migration from legacy streaming-enabled configs, with backups.
- Recovery notices after WebSocket reconnection or process restart when tasks were interrupted.
- Manual live QQ regression script covering text, files, fallback, reminders, progress cancellation and optional reconnect.

## [1.4.8] - 2026-12-12

### Fixed

- Reused QQ sessions now use the active inbound message for file, media, card, form and mention tools instead of stale `msg_id` / `event_id` values.
- Invalid or expired passive reply context now falls back once to an active message for text, rich media and card sends.
- Media send failures are recorded in structured logs for diagnosis.
- Scheduled prompt deliveries older than five minutes are no longer resumed after restart, preventing stale weather or report pushes.
- `/stream status` now reports the current state instead of showing usage.

## [1.4.7] - 2026-12-11

### Changed

- Official streaming is now off by default for private and group chats; `/stream on` remains available as an opt-in.

### Added

- No-progress watchdog (`watchdogSec`, default 120 seconds) with forced abort and tool-process cleanup.
- Persistent task journal with tool phase tracking; interrupted work is marked on restart and never replayed automatically.
- WebSocket READY timeout and connection close logging.

### Fixed

- `/stop` and `/new` now bypass the normal queue and clean up tool descendants after a bounded wait.
- Supervisor stop/restart now terminates the complete POSIX process group or Windows process tree, including bash-derived node/npm/ffmpeg processes.
- Skill execution now uses an isolated process group and terminates the full tree on timeout or abort.
- WebSocket connections that open but never send READY now reconnect instead of waiting forever.
- Progress and timeout warnings now re-check task activity inside the output queue and drain before the final reply, preventing late “仍在处理中” messages after completion.

## [1.4.6] - 2026-12-11

### Fixed

- Scheduled reminders now bypass passive streaming and input-status APIs, using active messages only.
- Centralized streaming/input-notify eligibility checks to prevent synthetic reminder IDs from entering passive reply paths.

## [1.4.5] - 2026-12-11

### Fixed

- `/resume` now displays custom session names created by `/name` before falling back to the first-message summary.

## [1.4.4] - 2026-12-11

### Changed

- Use Markdown by default for private chats so titles, emphasis, lists and links are consistently formatted.

## [1.4.3] - 2026-12-11

### Added

- Separate `scenes.c2c` and `scenes.group` settings for streaming, layout, progress interval, reply chunk limit and quick actions.
- Group chats now default to at most two reply chunks, desktop layout and no streaming.
- Group-chat system prompt now favors compact, single-message answers and concise summaries.

## [1.4.2] - 2026-12-11

### Fixed

- Acknowledge only interaction types 11 and 12, matching the official QQ interaction contract and avoiding unnecessary API calls.

### Added

- Official QQ documentation notes for Markdown, streaming and client-layout limitations.

## [1.4.1] - 2026-12-11

### Changed

- Use mobile-friendly Markdown for the `mobile` layout profile instead of plain text.

## [1.4.0] - 2026-12-11

### Added

- Content-aware reply layout engine with `auto`, `mobile`, `desktop`, `text` and `markdown` profiles.
- `/layout` command for switching reply layout in private chats.
- Layout decisions are recorded in structured logs for tuning.

## [1.3.4] - 2026-12-11

### Added

- `/name [名称]` command to view or rename the current QQ session's Pi session.

## [1.3.3] - 2026-12-11

### Fixed

- Decouple `qqctl doctor` runtime health from autostart installation so Docker/manual Supervisor deployments no longer report a false `error` when systemd is absent.
- Add deployment mode and explanatory notes to doctor output.

## [1.3.2] - 2026-12-11

### Changed

- Enable official single-chat streaming by default; `/stream off` remains available for stable non-streaming replies.

## [1.3.1] - 2026-12-11

### Added

- `/stream on|off|status` command for explicitly enabling or disabling experimental official streaming in private chats.

## [1.3.0] - 2026-12-11

### Added

- Real-device regression matrix and CI checklist for iOS, Android and desktop QQ.
- Enhanced `qqctl doctor` with service, gateway, persistence, disk, permission and recent-error health checks.
- Task history journal and form answer mailbox for restart recovery.
- API circuit breaker for auth, stream, interaction and message failures.
- `/usage` command and per-run token/cost logging.
- Security audit events for allowed/blocked tools and dangerous command confirmation.
- Fault-injection tests for corrupt caches, 429 responses and repeated 5xx failures.
- Release documentation consistency check.

### Fixed

- Restored form text answers are consumed by the next agent turn after a bridge restart.
- WebSocket heartbeat ACK timeouts now trigger a clean reconnect.

## [1.2.9] - 2026-12-11

### Changed

- Send the first progress notice after 30 seconds, then repeat every 60 seconds by default instead of every 30 seconds.

## [1.2.8] - 2026-12-11

### Added

- Persist task snapshots and form metadata across bridge restarts; interrupted tasks are marked failed on startup.
- Persist interaction IDs for duplicate callback protection after reconnects and restarts.
- Add Linux systemd unit verification and Windows startup script verification to CI.
- `/status` now includes task phase, elapsed time and queue depth.

### Fixed

- Detect missed WebSocket heartbeat acknowledgements and force a clean reconnect.
- Log identify, resume, invalid-session and heartbeat-timeout events.
- `/model`, `/thinking`, `/workspace` and `/resume` now stop the active generation before applying the command.
- Block subagent delegation tools in QQ remote sessions by default.

## [1.2.7] - 2026-12-11

### Added

- Unified per-session task states for running, stopping, stopped, failed and completed.
- Serialized progress, fallback and final messages per session to preserve ordering.
- Progress notices now include elapsed time and a pre-timeout warning 30 seconds before the limit.
- `/new` automatically stops the active generation before creating a new session.

### Fixed

- Timeout failures now clear task state and provide a recovery hint instead of leaving stale progress messages.
- Multi-step authorization prompts now require a short receipt and a verified per-item completion report.

## [1.2.6] - 2026-12-11

### Changed

- Disable automatic quoted replies by default.
- Set `referenceId` only for explicit quoted messages, preferring `ref_msg_idx` over the message's own `msg_idx`.

## [1.2.5] - 2026-12-11

### Changed

- Disable single-chat streaming by default; use input status, 30-second progress notices and complete chunked replies.
- Keep Markdown as the default reply format and limit replies to three chunks by default.

### Fixed

- Retry a Markdown reply as plain text when QQ returns an explicit HTTP 400 error, preventing raw Markdown symbols on incompatible clients.

## [1.2.4] - 2026-12-11

### Fixed

- Stop retrying stream recalls after a failed attempt to avoid QQ interface failure warnings.
- Skip recall calls for UUID stream IDs because the recall endpoint accepts `ROBOT...` message IDs only.
- Add a recall circuit breaker that temporarily skips further recall attempts after repeated failures.

## [1.2.3] - 2026-12-10

### Fixed

- Start streaming only after real model content arrives instead of opening a stream with a skeleton message.
- Batch stream updates to at least 120 new characters and 600 ms apart to reduce QQ API pressure.
- Retry transient stream finalization failures once before falling back.
- Keep input-status notifications active while waiting for the first stream chunk.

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

[Unreleased]: https://github.com/JammingLee/pi-qq-link/compare/v1.4.6...HEAD
[1.4.6]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.6
[1.4.5]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.5
[1.4.4]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.4
[1.4.3]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.3
[1.4.2]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.2
[1.4.1]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.1
[1.4.0]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.4.0
[1.3.4]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.3.4
[1.3.3]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.3.3
[1.3.2]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.3.2
[1.3.1]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.3.1
[1.3.0]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.3.0
[1.2.9]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.9
[1.2.8]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.8
[1.2.7]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.7
[1.2.6]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.6
[1.2.5]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.5
[1.2.4]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.4
[1.2.3]: https://github.com/JammingLee/pi-qq-link/releases/tag/v1.2.3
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
