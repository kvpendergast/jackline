# syntax=docker/dockerfile:1
#
# Multi-target production image for Jackline.
#   docker build -f deploy/Dockerfile --target api -t jackline-api .
#   docker build -f deploy/Dockerfile --target gateway -t jackline-gateway .
#   docker build -f deploy/Dockerfile --target web -t jackline-web .
#   docker build -f deploy/Dockerfile --target docs -t jackline-docs .
#   docker build -f deploy/Dockerfile --target migrate -t jackline-migrate .
#
# Published to GHCR by .github/workflows/publish-images.yml:
#   ghcr.io/kvpendergast/jackline-{api,gateway,web,docs,migrate}
#
# Runtime targets drop root:
#   api / gateway / migrate → UID/GID 10001 (`jackline`)
#   web / docs              → nginxinc/nginx-unprivileged (UID 101, listen 8080)

FROM node:26-bookworm-slim AS base
WORKDIR /app
# Official Node 26 images no longer ship Corepack. Install it from npm,
# then pin pnpm to the version in package.json "packageManager".
RUN npm install -g corepack@latest \
  && corepack enable \
  && corepack prepare pnpm@10.33.3 --activate \
  && apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 10001 jackline \
  && useradd --uid 10001 --gid 10001 --home-dir /home/jackline --create-home --shell /usr/sbin/nologin jackline

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile \
  && mkdir -p /home/jackline/.cache/node \
  && cp -a /root/.cache/node/corepack /home/jackline/.cache/node/corepack \
  && chown -R jackline:jackline /app /home/jackline

# Shared Node runtime: non-root, writable HOME for pnpm/tsx caches.
FROM deps AS node-runtime
ENV HOME=/home/jackline
ENV COREPACK_HOME=/home/jackline/.cache/node/corepack
USER jackline

# --- Runtime: API ---
FROM node-runtime AS api
ENV NODE_ENV=production
ENV API_HOST=0.0.0.0
EXPOSE 8080
HEALTHCHECK --interval=2s --timeout=3s --start-period=60s --start-interval=2s --retries=60 \
  CMD curl -fsS "http://127.0.0.1:${API_PORT:-8080}/health" || exit 1
CMD ["pnpm", "--filter", "@jackline/api", "start"]

# --- Runtime: Gateway ---
FROM node-runtime AS gateway
ENV NODE_ENV=production
ENV GATEWAY_HOST=0.0.0.0
EXPOSE 8081
HEALTHCHECK --interval=2s --timeout=3s --start-period=60s --start-interval=2s --retries=60 \
  CMD curl -fsS "http://127.0.0.1:${GATEWAY_PORT:-8081}/health" || exit 1
CMD ["pnpm", "--filter", "@jackline/gateway", "start"]

# --- One-shot: DB migrate ---
FROM node-runtime AS migrate
ENV NODE_ENV=production
CMD ["pnpm", "db:migrate"]

# --- Build: Admin UI ---
FROM deps AS web-build
RUN pnpm --filter @jackline/web build

# Unprivileged nginx cannot bind :80. Compose/Caddy/GKE proxy to :8080.
FROM nginxinc/nginx-unprivileged:1.31-alpine AS web
COPY deploy/nginx/web.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1

# --- Build: Docs (uses committed apps/docs/apis/openapi.json) ---
FROM deps AS docs-build
RUN pnpm --filter @jackline/docs build

FROM nginxinc/nginx-unprivileged:1.31-alpine AS docs
COPY deploy/nginx/docs.conf /etc/nginx/conf.d/default.conf
COPY --from=docs-build /app/apps/docs/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
