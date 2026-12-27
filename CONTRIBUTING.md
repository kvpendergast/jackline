# Contributing to Jackline

Thanks for helping improve Jackline. This repo is a pnpm monorepo (API, gateway, admin UI, docs, CLI, and shared packages).

## Quick start

1. Prerequisites: **Node 26+**, **pnpm 10.16+**, **Postgres 16+**
2. Copy env and set secrets (see [README](README.md#setup)):

   ```bash
   pnpm install
   cp .env.example .env
   ```

3. Migrate and run:

   ```bash
   pnpm db:migrate
   pnpm dev
   ```

   Or use Docker Compose — [Self-hosting](apps/docs/pages/self-hosting.mdx) / README “Docker”.

Optional: `pnpm env:check` fails fast on missing required env.

## Development loop

| Command | Purpose |
| --- | --- |
| `pnpm dev` | API + web + gateway (parallel) |
| `pnpm docs:dev` | Docs site (Zudoku) |
| `pnpm test` | Unit tests (no Postgres) |
| `pnpm test:integration` | Black-box API + gateway against Postgres |
| `MCP_PROTOCOL_VERSION=2025-03-26 pnpm --filter @jackline/integration-tests test:mcp-protocol` | Gateway MCP checks for one revision from `mcpProtocol.ts` |
| `pnpm --filter @jackline/web exec tsc -p tsconfig.json --noEmit` | Typecheck a package |

CI (`.github/workflows/ci.yml`) runs typecheck, unit tests, web build, integration, and betterleaks on every PR. The `integration` job also loops every revision in `MCP_SUPPORTED_PROTOCOL_VERSIONS` (`packages/shared/src/mcp/mcpProtocol.ts`).

## Pull requests

- Branch from `main`; keep changes focused.
- Prefer small PRs with a clear summary and test plan.
- Add or extend tests when fixing bugs or changing gateway/API behavior.
- Do not commit `.env`, secrets, or production credentials.
- Follow the coding rules in [AGENTS.md](AGENTS.md) (slices, neverthrow, zod, authz, secrets, logging, tests).
- Avoid drive-by refactors unrelated to the change.
- No personal email addresses in code, tests, or docs; use `example.com`.

## Architecture pointers

See [AGENTS.md](AGENTS.md) for the full architecture map and coding rules.

- **Control plane:** `apps/api` (Hono + OpenAPI)
- **MCP gateway:** `apps/gateway` (policy, proxy, audit)
- **Admin UI:** `apps/web`
- **Shared types / env:** `packages/shared`
- **Auth helpers:** `packages/auth` (Better Auth)
- **Integration suite:** `packages/integration-tests`

Product docs live under `apps/docs/pages/` (self-hosting, Cursor connect, authentication).

## Reporting issues

- Bugs and features: GitHub Issues on this repository.
- Security vulnerabilities: see [SECURITY.md](SECURITY.md) — do not open a public issue for sensitive reports.

## Code of conduct

Participation is covered by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
