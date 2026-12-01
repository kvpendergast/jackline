import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";
import {
  auth,
  loginProviderCookieHeader,
} from "@jackline/auth";
import {
  CREDENTIAL_PROVIDER_ID,
  getConfig,
  webTrustedOrigins,
} from "@jackline/shared";
import { createJacklineApp } from "./lib/http/createApp.js";
import type { JacklineEnv } from "./lib/http/env.js";
import {
  requestMiddleware,
  tenantContextMiddleware,
} from "./lib/request/index.js";
import { scimApp } from "./features/identity/scim.js";
import { oauthCallbackHandler } from "./features/oauth/handler.js";
import { oauthTokenHandler } from "./features/clients/tokenHandler.js";
import { oauthTokenRoute } from "./features/clients/tokenRoute.js";
import {
  asMetadataHandler,
  authorizeConsentHandler,
  authorizeGetHandler,
  dcrRegisterHandler,
  mcpTokenHandler,
  revokeHandler,
} from "./features/mcpOauth/index.js";
import {
  publicV1Features,
  rootFeatures,
  tenantV1Features,
} from "./registry.js";
import {
  agentCardHandler,
  a2aIngressHandler,
} from "./features/agents/a2aHandler.js";
import {
  ipQuotaMiddleware,
  tenantQuotaMiddleware,
} from "./lib/request/quotaMiddleware.js";
import { routeKey } from "./lib/authz/routeAccess.js";
import { shadowAuthz } from "./lib/authz/shadowAuthz.js";

const configResult = getConfig();
if (configResult.isErr()) throw configResult.error;
const config = configResult.value;
const trustedWebOrigins = webTrustedOrigins(config);

export const app = createJacklineApp();

app.use(
  "*",
  cors({
    origin: trustedWebOrigins,
    credentials: true,
  }),
);

app.use(
  "*",
  requestMiddleware as unknown as MiddlewareHandler<
    JacklineEnv,
    "*",
    {},
    Response
  >,
);

for (const feature of rootFeatures) {
  for (const { route, handler } of feature.routes) {
    app.openapi(route, handler);
  }
}

app.use("/api/auth/*", ipQuotaMiddleware("api.auth"));

app.on(["POST", "GET"], "/api/auth/*", async (c) => {
  const response = await auth.handler(c.req.raw);
  const authPath = new URL(c.req.url).pathname.replace(/^.*\/api\/auth/, "");

  // Non-secret OAuth/SSO provider slug from the callback path (e.g. "google"),
  // signed into a short-lived cookie — not a password.
  let providerSlug: string | null = null;
  const oauth2Match = authPath.match(/^\/oauth2\/callback\/([^/]+)/);
  const socialMatch = authPath.match(/^\/callback\/([^/]+)/);
  const isOAuthCallback = Boolean(oauth2Match?.[1] || socialMatch?.[1]);
  if (oauth2Match?.[1]) {
    providerSlug = oauth2Match[1];
  } else if (socialMatch?.[1]) {
    providerSlug = socialMatch[1];
  } else if (
    authPath === "/sign-in/email" &&
    c.req.method === "POST" &&
    response.ok
  ) {
    providerSlug = CREDENTIAL_PROVIDER_ID;
  }

  if (isOAuthCallback && response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (location) {
      try {
        const target = new URL(location, c.req.url);
        const error = target.searchParams.get("error");
        if (error) {
          c.get("requestContext").log.warn(
            {
              providerSlug,
              error,
              errorDescription: target.searchParams.get("error_description"),
            },
            "oauth callback redirected with error",
          );
        }
      } catch {
        // ignore malformed Location
      }
    }
  }

  // OAuth callbacks succeed with 302 + Set-Cookie; Response.ok is false for 3xx.
  const providerCookieOk =
    response.ok ||
    (isOAuthCallback && response.status >= 300 && response.status < 400);

  if (!providerSlug || !providerCookieOk) {
    return response;
  }

  const cfg = getConfig();
  if (cfg.isErr()) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.append(
    "Set-Cookie",
    loginProviderCookieHeader(providerSlug, cfg.value.BETTER_AUTH_SECRET, {
      secure: cfg.value.BETTER_AUTH_URL.startsWith("https://"),
    }),
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});

app.route("/scim/v2", scimApp);

/**
 * MCP OAuth authorization server (CIMD + DCR).
 * Outside /api/v1 and tenant middleware — public discovery + browser authorize.
 */
app.get("/.well-known/oauth-authorization-server", asMetadataHandler);
app.post("/oauth/register", ipQuotaMiddleware("api.auth"), dcrRegisterHandler);
app.get("/oauth/authorize", authorizeGetHandler);
app.post("/oauth/authorize/consent", authorizeConsentHandler);
app.post("/oauth/token", ipQuotaMiddleware("api.auth"), mcpTokenHandler);
app.post("/oauth/revoke", ipQuotaMiddleware("api.auth"), revokeHandler);

const v1 = createJacklineApp();

/** Browser OAuth redirect — must stay outside tenant middleware. */
v1.get("/oauth/callback", oauthCallbackHandler);

/**
 * OAuth2 client_credentials token endpoint — public (client secret auth).
 * Registered with plain post so form-urlencoded + Basic auth are not run
 * through the JSON OpenAPI validation hook; path is registered for /docs.
 * Admin API only — MCP tokens use POST /oauth/token on the app root.
 */
v1.post("/oauth/token", ipQuotaMiddleware("api.auth"), oauthTokenHandler);
v1.openAPIRegistry.registerPath(oauthTokenRoute);

v1.use("/signup", ipQuotaMiddleware("api.auth"));
v1.use("/signup/*", ipQuotaMiddleware("api.auth"));

v1.use("/trust/exchange", ipQuotaMiddleware("a2a.knock"));
v1.use("/networks/public/directory", ipQuotaMiddleware("a2a.directory"));
v1.use("/agent-registry", ipQuotaMiddleware("a2a.directory"));

for (const feature of publicV1Features) {
  for (const { route, handler } of feature.routes) {
    v1.openapi(route, handler);
  }
}

const tenantV1 = createJacklineApp();
tenantV1.use("*", tenantContextMiddleware);
tenantV1.use("*", tenantQuotaMiddleware());
for (const feature of tenantV1Features) {
  for (const { route, handler, access } of feature.routes) {
    // Rollout step 1: declared permissions run in shadow (log-only) mode
    // ahead of the route's existing guards; nothing new is denied.
    const existing = route.middleware
      ? Array.isArray(route.middleware)
        ? route.middleware
        : [route.middleware]
      : [];
    tenantV1.openapi(
      {
        ...route,
        middleware: [
          shadowAuthz(routeKey(route.method, `/api/v1${route.path}`), access),
          ...existing,
        ],
      },
      handler,
    );
  }
}
v1.route("/", tenantV1);

app.get(
  "/agents/:handle/.well-known/agent-card.json",
  agentCardHandler,
);
app.post("/a2a/:handle", a2aIngressHandler);

app.route("/api/v1", v1);

app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "Opaque",
  description:
    "OAuth2 access token: `jackline_at_` from POST /api/v1/oauth/token (client_credentials), or a short-lived `jackline_uat_` user token from POST /oauth/token (authorization_code + PKCE with resource=<api base>/api/v1, e.g. `jackline login`).",
});

app.openAPIRegistry.registerComponent("securitySchemes", "sessionCookie", {
  type: "apiKey",
  in: "cookie",
  name: "better-auth.session_token",
  description: "Browser session cookie from Better Auth (admin UI).",
});

app.doc("/docs", {
  openapi: "3.0.0",
  info: {
    version: "1.0.0",
    title: "Jackline API",
    description:
      "Jackline control-plane API. Authenticate with a browser session cookie (admin UI) or an OAuth2 client_credentials access token (public/machine API).",
  },
  servers: [
    {
      url: "http://127.0.0.1:8080",
      description: "Local development",
    },
  ],
  security: [{ bearerAuth: [] }, { sessionCookie: [] }],
});
