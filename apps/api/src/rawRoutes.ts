import type { RouteAccessDeclaration } from "./lib/authz/routeAccess.js";

/**
 * Access declarations for routes mounted in `app.ts` without `defineRoute`
 * (Better Auth, SCIM, the MCP OAuth authorization server, A2A, OpenAPI docs).
 * `authz.registry.test.ts` fails if a mounted route is missing here or an
 * entry here is no longer mounted. Paths are as mounted (Hono `:param` style).
 */
export type RawRouteDeclaration = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
} & RouteAccessDeclaration;

export const RAW_ROUTES: readonly RawRouteDeclaration[] = [
  { method: "GET", path: "/api/auth/*", public: "Better Auth sign-in, sign-up, session and OAuth callback endpoints" },
  { method: "POST", path: "/api/auth/*", public: "Better Auth sign-in, sign-up, session and OAuth callback endpoints" },
  { method: "GET", path: "/scim/v2/Users", public: "SCIM provisioning; authenticates with the tenant SCIM bearer token, not a session" },
  { method: "GET", path: "/scim/v2/Users/:id", public: "SCIM provisioning; authenticates with the tenant SCIM bearer token, not a session" },
  { method: "POST", path: "/scim/v2/Users", public: "SCIM provisioning; authenticates with the tenant SCIM bearer token, not a session" },
  { method: "GET", path: "/.well-known/oauth-authorization-server", public: "RFC 8414 authorization server metadata" },
  { method: "POST", path: "/oauth/register", public: "RFC 7591 dynamic client registration (review M2 tracks gating it)" },
  { method: "GET", path: "/oauth/authorize", selfService: "Signed-in user authorizes an MCP/CLI client for their own account (session checked in handler)" },
  { method: "POST", path: "/oauth/authorize/consent", selfService: "Signed-in user records consent for their own account (session checked in handler)" },
  { method: "POST", path: "/oauth/token", public: "OAuth token endpoint; authenticates with PKCE code or refresh token" },
  { method: "POST", path: "/oauth/revoke", public: "RFC 7009 token revocation; the token itself is the credential" },
  { method: "GET", path: "/agents/:handle/.well-known/agent-card.json", public: "A2A agent card for published agents" },
  { method: "POST", path: "/a2a/:handle", public: "A2A JSON-RPC ingress; authenticates with jka_ peer grant tokens" },
  { method: "GET", path: "/api/v1/oauth/callback", public: "Upstream OAuth redirect target; bound to the pending flow by state" },
  { method: "POST", path: "/api/v1/oauth/token", public: "client_credentials token endpoint; authenticates with the client secret" },
  { method: "GET", path: "/docs", public: "OpenAPI document" },
];
