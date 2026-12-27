import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { baseColumns } from "./columns.js";
import { tenants } from "./tenants.js";
import { servers } from "./servers.js";
import { connections } from "./connections.js";
import { tools } from "./tools.js";
import { user } from "./auth.js";
import { bytea } from "./bytea.js";

export const toolApprovalStatusEnum = pgEnum("tool_approval_status", [
  "pending",
  "approved",
  "declined",
  "consumed",
  "expired",
]);

/**
 * Pending upstream MRTR approvals for legacy MCP clients that cannot receive
 * input_required. Bound to the calling user; single-use after consume.
 */
export const toolApprovals = pgTable(
  "tool_approvals",
  {
    ...baseColumns,
    status: toolApprovalStatusEnum("status").notNull().default("pending"),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    toolId: uuid("tool_id")
      .notNull()
      .references(() => tools.id, { onDelete: "cascade" }),
    jacklineToolName: text("jackline_tool_name").notNull(),
    upstreamToolName: text("upstream_tool_name").notNull(),
    argsDigest: text("args_digest").notNull(),
    message: text("message").notNull(),
    requestedSchema: jsonb("requested_schema")
      .$type<Record<string, unknown>>()
      .notNull(),
    inputRequestKey: text("input_request_key").notNull(),
    ciphertext: bytea("ciphertext").notNull(),
    nonce: bytea("nonce").notNull(),
    keyVersion: integer("key_version").notNull(),
    decision: jsonb("decision").$type<Record<string, unknown> | null>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    index("tool_approvals_user_status_idx").on(t.userId, t.tenantId, t.status),
    index("tool_approvals_lookup_idx").on(
      t.tenantId,
      t.userId,
      t.connectionId,
      t.toolId,
      t.argsDigest,
      t.status,
    ),
  ],
);

/** Single-use nonces for sealed modern MRTR requestState blobs. */
export const mcpRequestStateNonces = pgTable(
  "mcp_request_state_nonces",
  {
    nonce: text("nonce").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("mcp_request_state_nonces_nonce_unique").on(t.nonce),
    index("mcp_request_state_nonces_expires_idx").on(t.expiresAt),
  ],
);

export type ToolApproval = typeof toolApprovals.$inferSelect;
export type NewToolApproval = typeof toolApprovals.$inferInsert;
