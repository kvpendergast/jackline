# Jackline

The open-source MCP control plane. Clip in, then go build.

Self-hostable **MCP policy gateway** + control-plane API and admin UI.

Clients (Cursor, Claude Code, internal agents) connect to Jackline as an MCP server. Jackline authenticates the caller, evaluates policy, proxies allowed tool calls, and records an audit trail.

## Status

**Phase 1 — foundation (self-host usable)**

| Area | Status |
| --- | --- |
| Monorepo (`pnpm`, TypeScript) | Done |
| Postgres + Drizzle (`tenants`, `memberships`, auth tables, `secrets`) | Done |
| Envelope crypto (`@jackline/crypto`) | Done |
| Better Auth (email/password + sessions) | Done |
| Control-plane API (`@jackline/api`) — health, signup, `/me`, product CRUD through secrets, OpenAPI | Done |
| Tenancy gate (`single` / `multi`) | Done |
| Signup lock after first org | Done — public Better Auth email signup closed; org create still allowed in `multi` |
| Request context + structured logging | Done |
| Admin UI (`@jackline/web`) | Steel Lattice; Dashboard, Settings, Chat drawer, Servers quick-add catalog, connections, access requests, audit |
| In-product Chat | TanStack AI on the API; tools via existing `/mcp` gateway; Settings → Chat (owner or admin) |
| Connector presets | Linear, Notion, Atlassian, Google Workspace, Google Cloud (full remote MCP list), Google APIs, GitHub, Sentry, Robinhood Trading/Banking, Instacart |
| MCP gateway (`@jackline/gateway`) | Streamable HTTP `/mcp`, policy filter, proxy, audit; upstream Zod schemas. Dual-era MCP revisions: [Protocol support](apps/docs/pages/protocol-support.mdx) |
| Tool sync | `POST /servers/:id/sync-tools` stores description + inputSchema |
| Upstream auth | `api_key` + `oauth` (access token, client credentials, refresh); mTLS deferred |
| Identity | OIDC SSO (Better Auth genericOAuth), SCIM Users, invites, team-scoped `team_admin` |
| Custom API / OpenAPI | `kind: api` HTTP proxy + OpenAPI JSON import via `docsUrl` |
| Audit trail | Gateway writes allow/deny/upstream_error with optional request/response JSON; A2A peer calls tagged `a2a.peer` |
| A2A agents | MVP — publish agent, knock/trust `jka_`, hosted tool execution, audit; see [docs](apps/docs/pages/a2a-agents.mdx) |
| Compose stand-up | Done — generic Docker + Postgres overlay; prod images on GHCR (`jackline-*`) with overridable `JACKLINE_*_IMAGE` |
| Public Admin API | OAuth2 `client_credentials` on `/api/v1/oauth/token`; Bearer on `/api/v1/*` |
| Docs site | Zudoku (`apps/docs`) — API reference auto-generated from OpenAPI |
| Member access | Self-serve clients/connections, mint `jkl_…`, tool toggles, server/tool `requiresApproval`, access requests + in-app notifications |
| Integration tests (`@jackline/integration-tests`) | Done — CI job boots API + gateway + Postgres; covers health, auth, MCP list/call, policy deny, quarantine, OAuth, audit |
| Observability (`@jackline/observability`) | Done — optional OTLP traces (HTTP, auth, policy, tool-call, upstream MCP/HTTP and Postgres spans); logs always on stdout JSON |
| Rate limits (`@jackline/quotas`) | Done — memory or Redis; gateway MCP deny audit on exceed; env overrides via `JACKLINE_RL_*` |

Next: Prometheus metrics.

## Community

- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- License: [MIT](LICENSE)

## Stack

- **API:** Hono + `@hono/zod-openapi`
- **DB:** Drizzle + Postgres
- **Auth:** Better Auth (identity only; Jackline owns tenants/memberships)
- **Errors:** neverthrow `Result` in services (DB calls included); handlers unwrap to the HTTP envelope and errors map to status codes once at the edge. Coding rules: [AGENTS.md](AGENTS.md)
- **License:** MIT

## Prerequisites

- Node 26+
- pnpm 10.16+ (supply-chain settings in `pnpm-workspace.yaml`: release age, trust policy, exotic subdeps)
- Postgres 16+

## Setup

```bash
pnpm install
cp .env.example .env
```

Generate secrets and put them in `.env`:

```bash
openssl rand -base64 32   # JACKLINE_MASTER_KEY (base64)
openssl rand -base64 32   # BETTER_AUTH_SECRET
```

Configure Postgres in `.env` (see `.env.example` for variable names):

```bash
# Required: set a local dev password (not committed)
POSTGRES_PASSWORD=your-dev-password

# Optional: leave DATABASE_URL empty — it is built from POSTGRES_* at startup.
# For Docker Compose on host port 5433, set POSTGRES_PORT=5433 when running natively.
```

Also set:

```bash
BETTER_AUTH_URL=http://127.0.0.1:8080
WEB_ORIGIN=http://127.0.0.1:5173
JACKLINE_TENANCY=single   # or multi
```

**Optional — platform Google login** (operator-configured; users don't need their own Google OIDC app):

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

Register redirect URI in Google Cloud Console:

```text
{BETTER_AUTH_URL}/api/auth/callback/google
```

Per-tenant SSO (Settings → SSO) can set **Require SSO**, **Allowed email domains**, and **Auto-create users** to enforce tenant OIDC over platform Google. A tenant's SSO provider can create new users and sign in users it created, but it never links onto an existing Jackline account (one that signed up with a password, Google, or another tenant's SSO), whatever `email_verified` it asserts.

Also: `deploy/docker-compose.yml` is the **generic Docker happy path** (Postgres + migrate + api + gateway + web + docs).

```bash
cp .env.example .env   # set POSTGRES_PASSWORD, JACKLINE_MASTER_KEY, BETTER_AUTH_SECRET
pnpm env:check            # optional — fail fast on missing env
docker compose -f deploy/docker-compose.yml up --build
```

### Production Compose (generic Docker)

Multi-stage images on **GHCR** (`ghcr.io/kvpendergast/jackline-*`) + Caddy (`deploy/compose.prod.yml`).  
**Bundled Postgres** (default self-host): add `compose.postgres.yml`.  
**BYO / Cloud SQL:** omit the overlay and set `DATABASE_URL`.

```bash
cp deploy/.env.prod.example .env.prod
# set JACKLINE_MASTER_KEY, BETTER_AUTH_SECRET, POSTGRES_PASSWORD

docker compose -f deploy/compose.prod.yml -f deploy/compose.postgres.yml \
  --env-file .env.prod pull
docker compose -f deploy/compose.prod.yml -f deploy/compose.postgres.yml \
  --env-file .env.prod up -d
```

`up --build` still works if you prefer building from source. Override `JACKLINE_*_IMAGE` to pin a tag or use a private mirror (see `apps/docs/pages/self-hosting.mdx`).

| URL | Service |
| --- | --- |
| http://localhost/ | Admin UI (API at `/api`, MCP at `/mcp`) |
| http://docs.localhost/ | Docs |
| http://localhost/openapi.json | OpenAPI JSON |
| http://localhost/health | API health |

**HTTPS:** set `JACKLINE_SITE_ADDRESS` / `JACKLINE_DOCS_SITE_ADDRESS` to bare hostnames (no `http://`), align `WEB_ORIGIN` / `BETTER_AUTH_URL` / `JACKLINE_PUBLIC_*` to `https://…`, and ensure ports 80/443 are reachable.

**Recipes** (see `apps/docs/pages/self-hosting.mdx`):

```bash
# BYO Postgres — omit compose.postgres.yml, set DATABASE_URL in .env.prod

# Gateway on its own published port; Caddy = control plane only
docker compose -f deploy/compose.prod.yml -f deploy/compose.postgres.yml \
  -f deploy/compose.gateway-split.yml --env-file .env.prod up -d

# No Caddy — publish api/gateway/web/docs for your own reverse proxy
docker compose -f deploy/compose.prod.yml -f deploy/compose.postgres.yml \
  -f deploy/compose.byo-edge.yml --env-file .env.prod up -d
```

GCP VM / Cloud SQL: `deploy/pulumi/README.md`.  
Single-node k3s + Cloudflare Tunnel: `deploy/k8s/README.md`.

Production images run as non-root (API/gateway/migrate UID 10001; web/docs unprivileged nginx on port 8080).
Build a single target:

```bash
docker build -f deploy/Dockerfile --target api -t jackline-api .
docker build -f deploy/Dockerfile --target gateway -t jackline-gateway .
docker build -f deploy/Dockerfile --target web -t jackline-web .
docker build -f deploy/Dockerfile --target docs -t jackline-docs .
```

Migrate and start:

```bash
pnpm db:migrate
pnpm --filter @jackline/api dev
# or all apps: pnpm dev
```

API listens on `http://127.0.0.1:8080` by default.

- Health: `GET /health`
- OpenAPI JSON: `GET /docs`
- Better Auth: `/api/auth/*`
- Jackline v1: `/api/v1/*`
- OAuth2 token (client_credentials): `POST /api/v1/oauth/token`
- Docs site (Zudoku): `pnpm docs:dev` → http://127.0.0.1:3000 (exports OpenAPI via `pnpm openapi:export`)

## In-product Chat

The admin UI Chat drawer is a first-party **Jackline Chat** client (`systemKey: jackline_chat`). Each member gets their own connection and `jkl_…` token (never sent to the browser). The API runs a TanStack AI `chat()` loop and calls tools through the existing MCP gateway (`/mcp`), so policy and audit match Cursor.

A full admin sets provider, model, and API key in **Settings → Chat** (stored in `chat_settings` + tenant secret `kind: llm_api_key`). LLM keys are not required at deploy. Grant roles on the Jackline Chat connection to expose tools; the default catalog is empty.

When the API and gateway are on different hosts (Compose/K8s), set `JACKLINE_INTERNAL_MCP_URL` to the gateway’s MCP URL on the private network (for example `http://gateway:8081/mcp`). Local processes default to `http://127.0.0.1:${GATEWAY_PORT}/mcp`.

## Tests

```bash
pnpm test                 # unit tests (no Postgres)
pnpm test:integration     # boots API + gateway against Postgres (CI job: integration)
```

Set `DATABASE_URL` or `POSTGRES_*` (see `.env.example`). Optionally point at an already-running stack with `INTEGRATION_API_URL` + `INTEGRATION_GATEWAY_URL`.

## Smoke test (manual curl)

### Create organization (first org in `single` mode)

```bash
curl -sS -c /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/signup \
  -H 'content-type: application/json' \
  -d '{
    "email": "you@example.com",
    "password": "password123",
    "name": "You",
    "organizationName": "Acme"
  }' | jq .
```

Expect `201` with `user`, `tenant`, `membership`, and session cookies.

In **`JACKLINE_TENANCY=single`**, a second signup returns `409` `TENANT_LIMIT_REACHED`.

After the first organization exists, Better Auth’s public email signup (`POST /api/auth/sign-up/email`) is **disabled** so strangers cannot create orphan user accounts. Additional humans should use invites (sign in + accept invite) or admin-created service users. Check availability with `GET /api/v1/signup/status`.

### Sign in (if an org already exists)

```bash
curl -sS -c /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/auth/sign-in/email \
  -H 'content-type: application/json' \
  -d '{
    "email": "you@example.com",
    "password": "password123"
  }' | jq .
```

### Current user + memberships

```bash
curl -sS -b /tmp/jackline-cookies.txt http://127.0.0.1:8080/api/v1/me | jq .
```

Expect `200` with:

```json
{
  "success": true,
  "data": {
    "user": { "id": "...", "email": "...", "name": "..." },
    "memberships": [
      {
        "id": "...",
        "role": "owner",
        "tenant": { "id": "...", "name": "...", "slug": "..." }
      }
    ]
  }
}
```

Without cookies, `/me` returns `401` `UNAUTHORIZED`.

### Servers (tenant-scoped)

Use a membership `tenant.id` from `/me` as `X-Jackline-Tenant-Id`. Mutations require an owner or admin role.

```bash
TENANT_ID='…' # from /me → data.memberships[0].tenant.id

# Create
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/servers \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{
    "name": "Example MCP",
    "baseUrl": "https://mcp.example.com",
    "authMethod": "api_key",
    "kind": "mcp"
  }' | jq .

# List (cursor page; default limit 50, max 100)
curl -sS -b /tmp/jackline-cookies.txt 'http://127.0.0.1:8080/api/v1/servers?limit=50' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" | jq .

# Next page (when data.nextCursor is non-null)
curl -sS -b /tmp/jackline-cookies.txt \
  "http://127.0.0.1:8080/api/v1/servers?limit=50&cursor=$NEXT_CURSOR" \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" | jq .

# Get / patch / delete
# GET    /api/v1/servers/:id
# PATCH  /api/v1/servers/:id   (e.g. {"status":"active"})
# DELETE /api/v1/servers/:id
```

List response shape: `{ "success": true, "data": { "items": [...], "nextCursor": "…" | null } }`.

New servers start as `status: pending`, `health: unknown`. `health` is gateway-owned (not patchable here).

### Tools (tenant-scoped)

Tools belong to a server. Mutations require an owner or admin role. Names are unique per `(tenant, server)`.

```bash
# Create (default status: needs_review)
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/tools \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{
    "name": "search",
    "serverId": "'"$SERVER_ID"'"
  }' | jq .

# List (optional serverId filter)
curl -sS -b /tmp/jackline-cookies.txt \
  "http://127.0.0.1:8080/api/v1/tools?limit=50&serverId=$SERVER_ID" \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" | jq .

# PATCH /api/v1/tools/:id  e.g. {"status":"active"}
# GET|DELETE /api/v1/tools/:id
```

### Roles (tenant-scoped)

Roles are `grant` or `deny` and bind tools via `role_tools`. Names unique per tenant. System roles cannot be deleted (or renamed/retyped).

```bash
# Create
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/roles \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{"name":"readers","type":"grant"}' | jq .

# Attach / replace / detach tools
# POST   /api/v1/roles/:id/tools          {"toolId":"..."}
# PUT    /api/v1/roles/:id/tools          {"toolIds":["..."]}
# DELETE /api/v1/roles/:id/tools/:toolId

# GET /api/v1/roles  |  GET|PATCH|DELETE /api/v1/roles/:id
```

`GET /roles/:id` returns `toolIds`.

### Users (tenant-scoped)

List members of the active tenant. Create **service** users (non-interactive subjects for Connections) as an owner or admin. Humans still come from `/signup`. Service users get a `member` membership; optional email, otherwise a synthetic unique address is assigned.

```bash
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/users \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{"kind":"service","name":"ci-bot"}' | jq .

# GET /api/v1/users?kind=service
# GET /api/v1/users/:id
```

### Clients (tenant-scoped)

Jackline front-door registrations: `interactive` (human harnesses) or `service` (machine / public Admin API). Names unique per tenant.

```bash
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/clients \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{"name":"cursor","kind":"interactive","apiRole":"member"}' | jq .

# GET /api/v1/clients?kind=interactive
# GET|PATCH|DELETE /api/v1/clients/:id
```

#### Public Admin API (OAuth2 client_credentials)

`service` clients can mint OAuth2 credentials. Access tokens authenticate the same `/api/v1` routes as session cookies (no `X-Jackline-Tenant-Id` required; tenant comes from the token).

```bash
# Create a service client + mint credentials (client_secret shown once)
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/clients \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{"name":"ci-bot","kind":"service","apiRole":"member"}' | jq .

CLIENT_ID='…'
curl -sS -b /tmp/jackline-cookies.txt -X POST \
  "http://127.0.0.1:8080/api/v1/clients/$CLIENT_ID/credentials" \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{}' | jq .
# → data.clientId, data.clientSecret, data.tokenUrl

# Exchange for an access token
curl -sS -X POST http://127.0.0.1:8080/api/v1/oauth/token \
  -H 'content-type: application/x-www-form-urlencoded' \
  -d "grant_type=client_credentials&client_id=$CLIENT_ID&client_secret=$CLIENT_SECRET" | jq .
# → access_token, token_type=Bearer, expires_in

# Call the Admin API with the Bearer token
curl -sS http://127.0.0.1:8080/api/v1/servers \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .

# Rotate / revoke
# POST   /api/v1/clients/:id/credentials   (rotates secret; revokes outstanding tokens)
# DELETE /api/v1/clients/:id/credentials
```

### Connections (tenant-scoped)

Policy target `(client, user)`. User must be a tenant member. Detail includes `roleIds` and `toolOverrides`.

```bash
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/connections \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{"clientId":"'"$CLIENT_ID"'","userId":"'"$USER_ID"'"}' | jq .

# Roles: POST|PUT /connections/:id/roles  DELETE /connections/:id/roles/:roleId
# Overrides: POST|PUT /connections/:id/tool-overrides
#            DELETE /connections/:id/tool-overrides/:toolId
# Credentials (gateway bearer): POST /connections/:id/credentials  (plaintext once)
#   GET /connections/:id/credentials  |  DELETE /connections/:id/credentials/:secretId
# GET /connections  |  GET|PATCH|DELETE /connections/:id
```

Mint returns `token` (`jkl_<secretId>.<secret>`) and an `mcp` snippet for Cursor/Claude:

```json
{
  "mcpServers": {
    "jackline": {
      "url": "http://127.0.0.1:8081/mcp",
      "headers": { "Authorization": "Bearer jkl_….…" }
    }
  }
}
```

One `gateway_token` per connection (schema unique). Rotate = revoke, then mint again.

Gateway MCP (`GATEWAY_PORT`, default 8081) — Streamable HTTP at `/mcp`. Auth via minted connection credential. `tools/list` is policy-filtered; `tools/call` proxies to upstream MCP or custom HTTP APIs (`kind: api` tools with method/path bindings). Upstream secrets: `api_key` or `oauth`. Clients may use MCP `2026-07-28` (`server/discover`) or the legacy `initialize` handshake; see [Protocol support](apps/docs/pages/protocol-support.mdx).

```bash
# Initialize (example JSON-RPC)
curl -sS http://127.0.0.1:8081/mcp \
  -H "Authorization: Bearer $JACKLINE_GATEWAY_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}' | jq .
# Supported revisions and 2026-07-28 clients: apps/docs/pages/protocol-support.mdx

# tools/list
curl -sS http://127.0.0.1:8081/mcp \
  -H "Authorization: Bearer $JACKLINE_GATEWAY_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | jq .
```

### Secrets (tenant-scoped)

Encrypted credentials via `@jackline/crypto` (local AES-GCM). List/get return **metadata only**. Reveal is admin-only.

Bindings (exactly one):
- server-level: `serverId`
- per-user upstream: `serverId` + `userId`
- gateway token: `connectionId`

```bash
curl -sS -b /tmp/jackline-cookies.txt -X POST http://127.0.0.1:8080/api/v1/secrets \
  -H 'content-type: application/json' \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" \
  -d '{
    "kind": "api_key",
    "name": "example",
    "value": "super-secret",
    "serverId": "'"$SERVER_ID"'"
  }' | jq .

# GET  /api/v1/secrets/:id/value   (decrypt; owner or admin)
# GET|PATCH|DELETE /api/v1/secrets/:id
```

### Audit events (tenant-scoped)

Gateway writes one row per `tools/call` (`allow` | `deny` | `allow_upstream_error`). No args/response payloads. Membership can list/get; no mutations.

```bash
curl -sS -b /tmp/jackline-cookies.txt "http://127.0.0.1:8080/api/v1/audit-events?limit=20" \
  -H "X-Jackline-Tenant-Id: $TENANT_ID" | jq .

# Filters: connectionId, clientId, userId, toolId, serverId, outcome
# GET /api/v1/audit-events/:id
```

## API notes

- Success: `{ "success": true, "data": ... }`
- Error: `{ "success": false, "error": { "code", "message", "details?" } }`
- List endpoints return cursor pages: `{ items, nextCursor }` (`limit` + optional `cursor` query)
- `/me` returns **all** memberships for the session user (client chooses active tenant later)
- Signup creates Better Auth user + Jackline tenant + `owner` membership
- Tenant-scoped routes run `tenantContextMiddleware` (`X-Jackline-Tenant-Id` + membership)
- Admin-only routes also declare `middleware: [requireFullAdmin]` on the route (Express-style)

## Observability

The API logs structured JSON to stdout (pretty-printed in development). Set `LOG_LEVEL` (`info` default).

**Correlation**

| Header / field | Role |
| --- | --- |
| `X-Request-Id` | Honored if sent; otherwise generated. Echoed on every response. |
| `traceparent` | Optional W3C header. Continued by the server span when tracing is on; its trace id is always copied into logs (`traceId` / `trace_id`). |

Stable log fields operators can ship to Loki/ELK/CloudWatch and alert on: `service` (`jackline-api` / `jackline-gateway`), `requestId`, `traceId`, `trace_id`, `span_id`, `tenantId`, `userId`, `authMethod`, `route`, `method`, `status`, `durationMs`, `errorCode`.

Error logs include a Honeycomb-style `err` object (`type`, `message`, `stack`) and a top-level `stack_trace` field for Google Cloud Logging / Error Reporting. In Logs Explorer: `jsonPayload.stack_trace:*` or `jsonPayload.err.stack:*`. Errors also carry `serviceContext.service` so Error Reporting groups them per service. On the GCP VM recipe the OpenTelemetry Collector (`deploy/logging/otel-collector-config.yaml`) maps Pino's numeric `level` to Cloud Logging severity, copies `msg` to `message` for the Logs Explorer summary line, and tags entries with the `gce_instance` resource so Error Reporting picks them up.

Request-complete lines are emitted for every call. Secrets, cookies, and `Authorization` values are never logged. As a backstop, pino redacts credential-shaped keys (`authorization`, `cookie`, `token`, `access_token`, `refresh_token`, `password`, `client_secret`, `apiKey`, …; see `LOG_REDACT_PATHS` in `packages/observability/src/logger.ts`). On the GCP VM recipe every container's logs land in Cloud Logging under log name `jackline`, with `labels.compose_service` identifying the container. See [`deploy/pulumi/README.md`](deploy/pulumi/README.md#logs-cloud-logging) for queries.

**Alerting (self-hosted)**

No built-in pager. Typical setup:

1. Alert on `level=error` or `errorCode` + 5xx rate from log shipper
2. Probe `GET /health` for liveness
3. Example Loki/LogQL-style filter: `{app="jackline-api"} \| json \| status >= 500`

On the **GCP VM** recipe, [`deploy/compose.otel.yml`](deploy/compose.otel.yml) runs OpenTelemetry Collector Contrib to ship Docker stdout into Cloud Logging and OTLP traces into Cloud Trace. See [`deploy/pulumi/README.md`](deploy/pulumi/README.md#logs-cloud-logging). Self-hosters can omit that overlay or point the collector at Loki/OTLP/etc.

### Tracing (OpenTelemetry)

Tracing is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. With it unset the SDK never starts and every span helper is a plain function call, so there is no runtime cost.

When it is set, the API and gateway export OTLP/HTTP (JSON) traces. W3C `traceparent` is honored on incoming requests, carried through the gateway, and sent to upstream MCP servers and HTTP APIs, so one MCP `tools/call` is a single trace:

```
POST /mcp                               (SERVER)  jackline.tenant.id, jackline.connection.id, jackline.client.id, jackline.request_id, http.response.status_code
├─ jackline.auth.resolve_connection
├─ jackline.policy.list_allowed_tools             jackline.policy.allowed_tool_count
│  └─ jackline.upstream.mcp.connect     (CLIENT)  schema fetch for upstream tools
└─ jackline.tool.call                             jackline.tool.name, jackline.tool.id, jackline.server.id, jackline.tool.outcome = success | deny | error, jackline.error_code
   ├─ jackline.upstream.mcp.call        (CLIENT)  jackline.upstream.tool_name, server.address, jackline.upstream.force_refresh, jackline.upstream.auth_rejected
   │  └─ jackline.upstream.mcp.connect  (CLIENT)
   ├─ jackline.upstream.http.call       (CLIENT)  custom HTTP API tools: http.request.method, server.address, http.response.status_code
   └─ pg.query:…                        (CLIENT)  Postgres auto-instrumentation (parameterised SQL text, never bound values)
```

Failures set span status `ERROR`. Thrown exceptions are recorded as span events. For errors returned as values, only the stable error code is recorded, because upstream messages can echo tool data; the full message stays in the logs, which share the trace's `trace_id` / `span_id`. A `gateway.mcp` rate-limit hit tags the server span `jackline.tool.outcome=deny`, `jackline.error_code=RATE_LIMITED` and writes a `deny` audit event (`toolName=gateway.mcp`, `reason=RATE_LIMITED`) before the 429.

Span data never includes tool arguments or results, URLs or query strings (they carry tool arguments), tokens, cookies, or emails. Only Postgres is auto-instrumented. Outbound `fetch` is traced by hand for the same reason. `GET /health` is not traced.

| Variable | Role |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP/HTTP collector URL. Either a base URL (`http://otel-collector:4318`, which gets `/v1/traces` appended per the OTel spec) or the full traces URL (`http://otel-collector:4318/v1/traces`). Unset means no export. |
| `OTEL_TRACES_SAMPLER_ARG` | Root sampling ratio `0`–`1` (default `1`). Parent-based: a sampled incoming `traceparent` is always kept. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Optional, read by the exporter. Auth headers for hosted backends, e.g. `x-honeycomb-team=…`. |
| `OTEL_RESOURCE_ATTRIBUTES` | Optional extra resource attributes, e.g. `deployment.environment=prod`. `service.name` is `jackline-api` / `jackline-gateway`. |
| `OTEL_BSP_SCHEDULE_DELAY` | Optional batch export delay in ms (default `5000`). |

Only traces are exported. The SDK's metric and log exporters are disabled, and logs stay on stdout.

**GCP VM recipe:** already on. Pulumi and `ci-render-env-prod.sh` set `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318/v1/traces`, and the collector in `deploy/compose.otel.yml` forwards to Cloud Trace with the `jackline-vm` service account (needs `roles/cloudtrace.agent`). The collector also lifts `trace_id` / `span_id` from the JSON logs so Logs Explorer links each line to its trace.

**Self-hosted:** point `OTEL_EXPORTER_OTLP_ENDPOINT` at any OTLP/HTTP receiver (OpenTelemetry Collector, Jaeger ≥ 1.35 on `:4318`, Grafana Tempo/Alloy, Honeycomb, …). Quick local check: `docker run -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one`, then set `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` and open http://127.0.0.1:16686.

Prometheus metrics are a follow-on; field names stay OTEL-friendly so export is additive.

## Personal CLI

Local MCP policy gateway (no control-plane required):

```bash
npm install -g @buildstuff/jackline   # when published; or pnpm --filter @buildstuff/jackline build && node apps/cli/dist/index.js
jackline init && jackline catalog && jackline serve
```

`/mcp` requires a long-lived local bearer (`jkl_…`) printed by `jackline init` / `jackline serve` / `jackline auth show`. See [`apps/cli/README.md`](apps/cli/README.md).

## Repo layout

```
apps/
  api/       # control-plane (Hono)
  web/       # Vite/React admin UI (Steel Lattice + shadcn)
  gateway/   # MCP gateway (Streamable HTTP)
  cli/       # personal Jackline CLI (@buildstuff/jackline)
  docs/      # Zudoku docs + OpenAPI reference
packages/
  shared/            # env, errors, tenancy, public DTOs, connector catalog
  db/                # Drizzle schema + migrations
  auth/              # Better Auth instance
  crypto/            # AES-GCM envelope encryption
  policy/            # policy evaluation
  observability/     # optional OTLP traces + HTTP spans
  email/             # console / SMTP / Resend connectors
  integration-tests/ # black-box API + gateway suite (CI)
```

## License

MIT
