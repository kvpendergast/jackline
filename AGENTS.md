# AGENTS.md — how to write code in Jackline

Rules for humans and coding agents (Cursor, cloud agents). Short on purpose: read it before your first change. Focused, glob-scoped reminders live in [`.cursor/rules/`](.cursor/rules) and point back here.

**MUST** = CI or review will block the PR. **SHOULD** = default unless you explain why in the PR.

## 1. Architecture map

| Path | What it is |
| --- | --- |
| `apps/api` | Control-plane API (Hono + `@hono/zod-openapi`), OAuth AS, A2A, SCIM |
| `apps/gateway` | MCP gateway: auth, policy, upstream proxy, audit |
| `apps/web` | Admin UI (React) |
| `apps/cli` | `jackline` CLI |
| `apps/docs` | Docs site (Zudoku); API reference generated from OpenAPI |
| `packages/shared` | Types, zod schemas, errors, env/config, upstream OAuth helpers |
| `packages/db` | Drizzle schema + migrations (Postgres) |
| `packages/auth` | Better Auth setup, token hashing |
| `packages/crypto` | `SecretBox` (AES-256-GCM), constant-time compare |
| `packages/policy` | Tool permission evaluation (gateway: which tools a connection may call) |
| `packages/authz` | Org-role permission catalog and pure `authorize` / `scopeFilter` / `canAssignRole` (control plane: who may do what) |
| `packages/quotas` | Rate limits (memory / Redis) |
| `packages/observability` | Logger, OTel tracing (`withSpan`, `tracedFetch`) |
| `packages/integration-tests` | Black-box suite: spawns api + gateway against Postgres |
| `deploy/` | Dockerfile, compose, Caddy, Pulumi (GCP VM) |

Request flow: client → Caddy → `api` (`/api/*`, `/oauth/*`, `/a2a/*`, `/scim/*`) or `gateway` (`/mcp`) → Postgres / upstream MCP or HTTP APIs.

## 2. Vertical slices (API)

Each feature is one folder: `apps/api/src/features/<name>/`

| File | Owns |
| --- | --- |
| `route.ts` | `defineRoute(...)` definitions: path, method, **access declaration**, zod schemas, role middleware, OpenAPI docs |
| `handler.ts` | `RouteHandler`s: read validated input → call **one** service → envelope |
| `service.ts` | `<name>Services` object: business logic **and** all DB access; returns `Result` |
| `resource.ts` | `export const Feature = { routes, services } as const` |
| `index.ts` | Public surface: `Feature` with handlers + an `AppSlice` with a fixed `routeOrder` |

- Register the slice in `apps/api/src/registry.ts`: `publicV1Features` (no tenant header), `tenantV1Features` (tenant context + membership), or `rootFeatures` (health/probes).
- Larger features MAY add focused modules (`syncTools.ts`, `toolSyncPlan.ts`); they follow the service rules below. Pure logic SHOULD live in its own file so it can be unit-tested without a DB.

## 3. Separation of concerns

- **Handlers are thin.** No branching business rules, no loops over domain data, no HTML, no polling. Parse → service → `c.json(okEnvelope(value), status)`.
- **Services own business logic and DB access.** MUST NOT import `@jackline/db` in `route.ts` or `handler.ts`.
- **No cross-feature reach-ins.** Import another feature only through its `index.ts` (`../servers/index.js`), never its `service.ts` internals. Logic two features need goes to `packages/*` or `apps/api/src/lib/`.
- **Gateway** mirrors this: `lib/auth` (who), `lib/policy` (what's allowed), `lib/mcp` (proxy), `lib/audit` (record). Keep HTTP wiring in `app.ts`.

## 4. Errors: neverthrow

- Services and libs MUST return `Result<T, JacklineError>` / `ResultAsync` (from `neverthrow`) and MUST NOT `throw`. Exception: inside a `db.transaction` callback, throw to roll back, then convert to `err(...)` at the transaction boundary.
- DB calls are fallible: wrap them (`ResultAsync.fromPromise(db..., toJacklineError)`), don't let a rejected promise escape a `Result`-typed function.
- Use `JacklineError` subclasses from `@jackline/shared` (`BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `SetupError`, …). Don't invent ad-hoc `Error`s or status codes in services.
- Handlers unwrap: `if (result.isErr()) throw result.error;` then the envelope. Errors are mapped to HTTP **once**, in `jacklineOnError` (`apps/api/src/lib/http/mapError.ts`) / gateway `app.onError`.
- Never swallow errors. `.catch(() => undefined)` is only for best-effort cleanup (`close()`); anything else logs and returns `err`. Compensating writes belong in a transaction.
- Error messages MUST NOT contain tokens, secrets, or upstream response bodies beyond a short, already-safe preview.

## 5. Validation: zod at every edge

- Every external input is parsed with zod before use: route params/query/body (`z.strictObject`), OAuth form bodies, SCIM, A2A JSON-RPC, CIMD/DCR documents, upstream responses we interpret.
- No `as SomeType` on external data. `any` and `as unknown as` are banned outside small, commented adapter shims.
- Config comes from `getConfig()` (validated env). Don't read `process.env` directly in app code.
- Schemas shared by api, gateway, web or cli live in `packages/shared/src/types`.

## 6. Authorization and tenancy

- **Every route declares its access** with `defineRoute` (MUST; it won't compile otherwise): exactly one of `permission: "<resource>:<action>"` from `@jackline/authz`, `selfService: "<reason>"` (any signed-in caller acting on their own account), or `public: "<reason>"` (no session; tenant routes can't be public). Routes mounted outside `defineRoute` in `app.ts` (Better Auth, SCIM, OAuth AS, A2A) are declared in `apps/api/src/rawRoutes.ts`. `authz.registry.test.ts` fails on any undeclared route and snapshots route → access in `authz-routes.snapshot.txt`; update it with `UPDATE_AUTHZ_SNAPSHOT=1 pnpm --filter @jackline/api test` and review the diff like a security change.
- **Declared permissions are enforced** by the tenant mount loop (`enforceAuthz`, 403 + `authz.denied` log; deny by default). That is the function-level check; object scope (own / team / tenant) is still the service's job: use `authorize` / `scopeFilter` / `canAssignRole` from `@jackline/authz` (via `lib/authz/actor.ts`), not `actor.role === ...` string checks. There are no `requireAdmin` / `requireFullAdmin` middlewares any more.
- Service functions that act for a user take the actor (`ActorAuthz { userId, role, team }`) and enforce, in order: **tenant** (row belongs to `tenantId`), **team** (delegated admins are team-scoped), **ownership** (members only touch their own rows). Use the shared helpers (`scopeFilter`/`authorize`, `resolveTeamFilter`, `requireScopedConnection`-style ownership checks); don't re-implement them.
- **Every query on a tenant table filters `tenantId`**, including joins (match `tenantId` on both sides) and updates/deletes.
- Revoked/quarantined/disabled state is only cleared by an admin action, never as a side effect of login or token refresh.
- Sensitive reads (secret values, audit payloads) are admin-only and audited.

## 7. Secrets and tokens

- Encrypt with `getSecretBox()` and an AAD that binds the row (`secretAad({ tenantId, kind, serverId, userId, connectionId })` or a purpose-specific helper). A new secret kind MUST define its AAD.
- Never decrypt into logs, errors, spans or API responses. User-bound secrets are not revealable.
- Tokens are prefixed (`jackline_at_`, `jackline_uat_`, `jackline_mcp_`, `jkl_`, `jka_`, `jackline_rat_`), stored as SHA-256 hashes (`hashToken`), and compared with constant-time helpers (`timingSafeEqualHex`). New token types follow the same pattern.

## 8. Outbound HTTP

- Any request to a **user-supplied URL** (server base URL, OpenAPI `docsUrl`, OAuth/CIMD/SSO discovery, token endpoints) MUST go through the SSRF-guarded client: today `safeFetch` (`apps/api/src/lib/http/safeFetch.ts`); a shared guard in `packages/` covering gateway and API is planned — use it once it lands. No bare `fetch` to user URLs.
- Requests built from tool arguments MUST stay on the configured base URL (no `..`, no absolute override).

## 9. Logging and tracing

- pino child loggers carrying ids (`tenantId`, `userId`, `connectionId`, `serverId`, `requestId`). Message style: `Feature.services.op`. `debug` for reads, `info` for writes, `warn`/`error` with `{ err }`.
- **Ids only.** Never log or put on spans: tokens, secrets, tool arguments, tool results, request/response bodies, emails, or full URLs with query strings.
- Tracing via `@jackline/observability` (`withSpan`, `tracedFetch`); span attributes follow the same ids-only rule.

## 10. Testing

- Runner: `node:test` via tsx, `describe`/`it` + `node:assert/strict`.
- Unit tests sit next to the code (`foo.ts` → `foo.test.ts`) and need no Postgres. Package `test` scripts SHOULD use a glob so new files run automatically.
- Integration tests: `packages/integration-tests/src/*.integration.test.ts`, using the helpers in `src/helpers` (`stack.ts`, `provision.ts`, `client.ts`).
- **Any authz change (new route, role, ownership or tenant rule) MUST add a member-vs-admin test** and, for tenant data, a cross-tenant test.
- Bug fixes come with a test that fails before the fix.

## 11. Shared code

- Code used by both api and gateway (secret box, quotas wiring, OAuth refresh/lock, token hashing, bearer parsing) lives in `packages/*`. Never copy-paste between apps.

## 12. Naming and layout

- camelCase file and folder names (`accessRequests/`, `syncTools.ts`); ESM imports with `.js` suffix.
- Services object: `<feature>Services`; resource object: PascalCase singular (`Secret`, `Connection`).
- DB schema in `packages/db/src/schema/<table>.ts`; shared zod/types in `packages/shared/src/types/<topic>.ts`.
- JSDoc explains **why** (cite RFCs where relevant), not what.

## 13. Pull requests

- Small, focused PRs off `main`; one concern each. Describe the change and a test plan.
- Tests included; CI green (typecheck, unit, integration, build, betterleaks) before merge. Merging to `main` deploys prod.
- Every PR MUST have one of these labels: `type: feature`, `type: fix`, `type: security`, `type: chore`, `type: docs`. CI fails without one. Dependabot PRs are exempt. Add `skip-release-notes` to omit a PR from the generated changelog.
- PR titles become the GitHub release-note lines after each successful prod deploy. Write a title that reads clearly in the changelog. Security PR titles describe the improvement, not how to exploit it.
- After a successful prod deploy, CI creates a GitHub Release tagged `prod-YYYY-MM-DD-<shortsha>`. The date is America/Chicago (CT), not UTC. Notes are generated from merged PRs since the previous prod release (see `.github/release.yml`).
- No secrets, `.env` files, production values, or personal email addresses anywhere: code, tests, docs, fixtures, prompts. Examples use `example.com` (`you@example.com`, `jackline.example.com`).
- Commit with your GitHub noreply address.

## Known deviations, being fixed

Current code does not yet meet every rule above. Follow the rules for new code; don't copy these patterns. Tracked from the 2026-11-29 security & code quality review (finding ids in brackets).

- **Authorization coverage:** a few tenant routes rely on default member access without a service-side ownership check, and some revocation paths need hardening (H1–H3, M4, L5). Fixes in progress; details are tracked privately per [SECURITY.md](SECURITY.md).
- **Outbound fetch:** several upstream and discovery calls don't use the SSRF guard yet (H4, M2, M5).
- **neverthrow:** DB calls aren't wrapped; a few services/libs still throw (`signup`, `servers`, `safeFetch`, `lockSecretRow`); some compensating deletes swallow errors (Q1).
- **Slices:** `identity/scim.ts` is a single-file feature without route/service/zod; several non-service modules query the DB; a few cross-feature imports bypass `index.ts` (Q2, Q4).
- **Duplication:** `quotas.ts`, `secretBox.ts`, `lockSecretRow`, `hashToken`, `extractBearer` are duplicated between api and gateway (Q3).
- **Logging:** some failure paths log payloads or emails (M10).
- **Tests:** no member-vs-admin route matrix yet; some packages list test files explicitly; lint is a placeholder; the integration harness can leak child processes (Q5, Q7).
