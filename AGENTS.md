# Project Context

- **Module**: Nuxt module for Electron window, protocol, logger, and test helpers.
- **Test App**: `playground` is both the module fixture and the Electron test app.
- **Electron Tests**: Playwright tests live in `playground/test/electron`.

## Commands

Lint, format, and typecheck: `pnpm lint`.

Tests:
- `devenv shell -- pnpm --dir playground test:electron:only /path/to/test/file` - Playwright Electron tests against the running playground server.
- `devenv shell -- pnpm --dir playground test:electron:dev /path/to/test/file` - Electron tests in dev mode.
- `devenv shell -- pnpm test:electron` - builds, then runs the Electron tests.

DO NOT run any other commands for tests, they must be run exactly as quoted.

The playground Nuxt server runs separately from the tests. Start it with `devenv up --detach --offline`.

## Auto Loaded Skills

# Devenv Skill

!`cat_skill ~/.skills/software-development/devenv-repo/SKILL.md`

