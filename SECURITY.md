# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub Security Advisories:

https://github.com/jamminglee/pi-qq-bridge/security/advisories/new

Do not open a public issue containing credentials, tokens, OpenIDs, private messages or exploit details.

## Sensitive data

Never commit or attach:

- QQ AppSecret or access tokens
- `~/.pi/agent/qq/config.json`
- User or group OpenIDs
- Runtime state, reminders, session files or logs
- Whisper models, virtual environments or downloaded OCR data

The repository ignores these paths and release workflows scan package contents before publishing.

## Remote tool risk

QQ messages are untrusted remote input. `bash`, `edit`, `write`, network tools and global extensions can expose or modify local data. Keep `allowedTools` read-only unless required, use per-user and per-group policies, and leave `dangerousConfirm` enabled.

## Supported versions

Security fixes target the latest released minor version. Upgrade with:

```bash
npx --yes pi-qq-link@latest update
```
