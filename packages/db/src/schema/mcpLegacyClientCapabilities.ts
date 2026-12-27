import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { baseColumns } from "./columns.js";
import { tenants } from "./tenants.js";
import { connections } from "./connections.js";

/**
 * Legacy MCP `initialize` client capabilities, keyed by connection and
 * optional Mcp-Session-Id so every gateway instance can relay form
 * elicitation after a restart. Stores capability flags only — never tokens.
 */
export const mcpLegacyClientCapabilities = pgTable(
  "mcp_legacy_client_capabilities",
  {
    ...baseColumns,
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    storeKey: text("store_key").notNull(),
    capabilities: jsonb("capabilities")
      .$type<Record<string, unknown>>()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("mcp_legacy_client_capabilities_connection_key_unique").on(
      t.connectionId,
      t.storeKey,
    ),
    index("mcp_legacy_client_capabilities_expires_idx").on(t.expiresAt),
    index("mcp_legacy_client_capabilities_tenant_connection_idx").on(
      t.tenantId,
      t.connectionId,
    ),
  ],
);

export type McpLegacyClientCapabilities =
  typeof mcpLegacyClientCapabilities.$inferSelect;
export type NewMcpLegacyClientCapabilities =
  typeof mcpLegacyClientCapabilities.$inferInsert;
