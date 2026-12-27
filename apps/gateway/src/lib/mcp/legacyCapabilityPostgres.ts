import { and, eq, lte } from "drizzle-orm";
import { db, mcpLegacyClientCapabilities } from "@jackline/db";
import { isRecord, SetupError } from "@jackline/shared";
import {
  setDurableLegacyCapabilityStore,
  type DurableLegacyCapabilityStore,
  type LegacyCapabilityRecord,
} from "./legacyCapabilityCache.js";

function asCapabilities(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

const postgresStore: DurableLegacyCapabilityStore = {
  async get(tenantId, connectionId, storeKey) {
    try {
      const [row] = await db
        .select()
        .from(mcpLegacyClientCapabilities)
        .where(
          and(
            eq(mcpLegacyClientCapabilities.tenantId, tenantId),
            eq(mcpLegacyClientCapabilities.connectionId, connectionId),
            eq(mcpLegacyClientCapabilities.storeKey, storeKey),
          ),
        )
        .limit(1);
      if (!row) return null;
      if (row.expiresAt.getTime() <= Date.now()) {
        await db
          .delete(mcpLegacyClientCapabilities)
          .where(
            and(
              eq(mcpLegacyClientCapabilities.tenantId, tenantId),
              eq(mcpLegacyClientCapabilities.id, row.id),
            ),
          );
        return null;
      }
      return {
        capabilities: asCapabilities(row.capabilities),
        expiresAt: row.expiresAt.getTime(),
      };
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : "failed to load legacy client capabilities";
      throw new SetupError(message);
    }
  },

  async put(tenantId, connectionId, storeKey, record: LegacyCapabilityRecord) {
    const expiresAt = new Date(record.expiresAt);
    try {
      await db
        .insert(mcpLegacyClientCapabilities)
        .values({
          tenantId,
          connectionId,
          storeKey,
          capabilities: record.capabilities,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: [
            mcpLegacyClientCapabilities.connectionId,
            mcpLegacyClientCapabilities.storeKey,
          ],
          set: {
            tenantId,
            capabilities: record.capabilities,
            expiresAt,
            updatedAt: new Date(),
          },
        });
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : "failed to persist legacy client capabilities";
      throw new SetupError(message);
    }
  },

  async deleteExpired(now) {
    try {
      await db
        .delete(mcpLegacyClientCapabilities)
        .where(lte(mcpLegacyClientCapabilities.expiresAt, new Date(now)));
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : "failed to clean expired legacy client capabilities";
      throw new SetupError(message);
    }
  },
};

export function usePostgresLegacyCapabilityStore(): void {
  setDurableLegacyCapabilityStore(postgresStore);
}
