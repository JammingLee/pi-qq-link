# Contributing

Thanks for contributing to Pi QQ Bridge.

## Development setup

Requirements: macOS, Node.js 22.19+, Pi, Git and Homebrew.

```bash
git clone https://github.com/jamminglee/pi-qq-bridge.git
cd pi-qq-bridge
npm install --ignore-scripts
npm run check
npm test
```

For full local media features, run:

```bash
node scripts/install.mjs setup
```

## Pull requests

1. Create a focused branch from `main`.
2. Add or update tests for behavior changes.
3. Run `npm run check`, `npm test`, and `npm run test:e2e`.
4. Run `node scripts/check-sensitive.mjs` and `node scripts/check-package.mjs`.
5. Update `CHANGELOG.md` under `Unreleased` when user-visible behavior changes.
6. Open a pull request with a clear description and verification steps.

## Commit style

Use conventional commits where practical:

- `feat:` new functionality
- `fix:` bug fixes
- `docs:` documentation only
- `refactor:` code restructuring
- `test:` test changes
- `chore:` maintenance

## Reporting bugs

Include OS, Node/Pi versions, QQ client platform, reproduction steps and redacted logs. Never include AppSecret, access tokens, full OpenIDs or private conversation content.
