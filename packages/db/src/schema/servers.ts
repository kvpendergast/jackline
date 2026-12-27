import {
  boolean,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { baseColumns } from "./columns.js";
import { tenants } from "./tenants.js";
import { oauthApps } from "./oauthApps.js";

export const serverAuthMethodEnum = pgEnum("server_auth_method", [
  "oauth",
  "api_key",
  "mtls",
]);
export const serverSourceEnum = pgEnum("server_source", ["custom", "catalog"]);
export const serverKindEnum = pgEnum("server_kind", ["mcp", "api"]);
export const serverStatusEnum = pgEnum("server_status", [
  "pending",
  "active",
  "disabled",
]);
export const serverHealthEnum = pgEnum("server_health", [
  "unknown",
  "healthy",
  "unhealthy",
]);
export const serverCredentialModeEnum = pgEnum("server_credential_mode", [
  "shared",
  "subject_required",
  "either",
]);

export const servers = pgTable(
  "servers",
  {
    ...baseColumns,
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    authMethod: serverAuthMethodEnum("auth_method").notNull(),
    credentialMode: serverCredentialModeEnum("credential_mode")
      .notNull()
      .default("either"),
    source: serverSourceEnum("source").notNull().default("custom"),
    kind: serverKindEnum("kind").notNull(),
    status: serverStatusEnum("status").notNull().default("pending"),
    health: serverHealthEnum("health").notNull().default("unknown"),
    /** Last MCP protocol version negotiated with this upstream. */
    lastNegotiatedProtocolVersion: text("last_negotiated_protocol_version"),
    /** Last MCP era negotiated with this upstream (`modern` or `legacy`). */
    lastNegotiatedProtocolEra: text("last_negotiated_protocol_era"),
    connectorKey: text("connector_key"),
    docsUrl: text("docs_url"),
    /** Upstream OAuth app — authorize endpoint (auth-code Connect). */
    oauthAuthorizeUrl: text("oauth_authorize_url"),
    /** Upstream OAuth app — token endpoint. */
    oauthTokenUrl: text("oauth_token_url"),
    /** Default scopes string (provider-specific delimiter, e.g. Linear commas). */
    oauthScopes: text("oauth_scopes"),
    /** RFC 7591 dynamic client registration endpoint (custom MCP OAuth). */
    oauthRegistrationUrl: text("oauth_registration_url"),
    /** RFC 8707 resource indicator sent on authorize/token/refresh. */
    oauthResource: text("oauth_resource"),
    /** Public OAuth client id (secret stored separately as kind oauth_client). */
    oauthClientId: text("oauth_client_id"),
    /**
     * Optional shared OAuth app. When set, Connect / token exchange / refresh
     * use the app's client id + secret instead of the per-server fields.
     */
    oauthAppId: uuid("oauth_app_id").references(() => oauthApps.id, {
      onDelete: "set null",
    }),
    /**
     * When true, members must request access to this server.
     * When false, members may self-attach auto-allowed tools.
     */
    requiresApproval: boolean("requires_approval").notNull().default(true),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("servers_tenant_name_unique").on(t.tenantId, t.name)],
);

export type Server = typeof servers.$inferSelect;
export type NewServer = typeof servers.$inferInsert;
