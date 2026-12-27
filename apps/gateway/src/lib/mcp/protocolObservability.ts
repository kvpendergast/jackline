import { and, eq } from "drizzle-orm";
import type { Logger } from "pino";
import { connections, db, servers } from "@jackline/db";
import type { McpProtocolEra } from "@jackline/shared";

export {
  mcpProtocolLogFields,
  type McpProtocolLogFields,
} from "./protocolLogFields.js";

export async function recordServerNegotiatedProtocol(
  log: Logger,
  tenantId: string,
  serverId: string,
  protocolVersion: string,
  era: McpProtocolEra,
): Promise<void> {
  try {
    await db
      .update(servers)
      .set({
        lastNegotiatedProtocolVersion: protocolVersion,
        lastNegotiatedProtocolEra: era,
      })
      .where(and(eq(servers.id, serverId), eq(servers.tenantId, tenantId)));
  } catch (cause) {
    log.warn(
      { err: cause, serverId, tenantId },
      "recordServerNegotiatedProtocol failed",
    );
  }
}

export async function recordConnectionClientProtocol(
  log: Logger,
  tenantId: string,
  connectionId: string,
  protocolVersion: string | null,
  era: McpProtocolEra,
): Promise<void> {
  try {
    await db
      .update(connections)
      .set({
        lastClientProtocolVersion: protocolVersion,
        lastClientProtocolEra: era,
      })
      .where(
        and(
          eq(connections.id, connectionId),
          eq(connections.tenantId, tenantId),
        ),
      );
  } catch (cause) {
    log.warn(
      { err: cause, connectionId, tenantId },
      "recordConnectionClientProtocol failed",
    );
  }
}
