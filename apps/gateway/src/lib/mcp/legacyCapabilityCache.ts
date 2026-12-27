import { isRecord } from "@jackline/shared";

/** Sliding TTL for stored initialize capabilities (active sessions refresh on read). */
export const LEGACY_CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_SESSION_ID_LENGTH = 256;

export type LegacyCapabilityRecord = {
  capabilities: Record<string, unknown>;
  expiresAt: number;
};

export type LegacyCapabilityLookup = {
  found: boolean;
  capabilities: Record<string, unknown>;
};

export type DurableLegacyCapabilityStore = {
  get(
    tenantId: string,
    connectionId: string,
    storeKey: string,
  ): Promise<LegacyCapabilityRecord | null>;
  put(
    tenantId: string,
    connectionId: string,
    storeKey: string,
    record: LegacyCapabilityRecord,
  ): Promise<void>;
  deleteExpired(now: number): Promise<void>;
};

type CacheEntry = LegacyCapabilityRecord & {
  tenantId: string;
  connectionId: string;
};

const cache = new Map<string, CacheEntry>();

export function createMemoryLegacyCapabilityStore(): DurableLegacyCapabilityStore {
  const rows = new Map<string, LegacyCapabilityRecord & { tenantId: string; connectionId: string }>();

  function rowKey(
    tenantId: string,
    connectionId: string,
    storeKey: string,
  ): string {
    return `${tenantId}:${connectionId}:${storeKey}`;
  }

  return {
    async get(tenantId, connectionId, storeKey) {
      const row = rows.get(rowKey(tenantId, connectionId, storeKey));
      if (!row) return null;
      if (row.expiresAt <= Date.now()) {
        rows.delete(rowKey(tenantId, connectionId, storeKey));
        return null;
      }
      return { capabilities: row.capabilities, expiresAt: row.expiresAt };
    },
    async put(tenantId, connectionId, storeKey, record) {
      rows.set(rowKey(tenantId, connectionId, storeKey), {
        tenantId,
        connectionId,
        capabilities: record.capabilities,
        expiresAt: record.expiresAt,
      });
    },
    async deleteExpired(now) {
      for (const [key, row] of rows) {
        if (row.expiresAt <= now) rows.delete(key);
      }
    },
  };
}

let durable: DurableLegacyCapabilityStore = createMemoryLegacyCapabilityStore();

export function setDurableLegacyCapabilityStore(
  store: DurableLegacyCapabilityStore,
): void {
  durable = store;
}

export function resetDurableLegacyCapabilityStore(): void {
  durable = createMemoryLegacyCapabilityStore();
}

export function mcpSessionIdFromHeaders(headers: Headers): string | null {
  const raw = headers.get("mcp-session-id")?.trim() ?? "";
  if (!raw || raw.length > MAX_SESSION_ID_LENGTH) return null;
  return raw;
}

/** Session-scoped key when Mcp-Session-Id is present; otherwise the connection id. */
export function legacyCapabilityStoreKey(
  connectionId: string,
  sessionId: string | null | undefined,
): string {
  return sessionId ? `${connectionId}:${sessionId}` : connectionId;
}

export function sanitizeClientCapabilities(
  value: unknown,
): Record<string, unknown> {
  if (!isRecord(value)) return {};
  try {
    const cloned: unknown = JSON.parse(JSON.stringify(value));
    return isRecord(cloned) ? cloned : {};
  } catch {
    return {};
  }
}

function cacheId(
  tenantId: string,
  connectionId: string,
  storeKey: string,
): string {
  return `${tenantId}:${connectionId}:${storeKey}`;
}

function readCache(
  tenantId: string,
  connectionId: string,
  storeKey: string,
): LegacyCapabilityLookup | null {
  const entry = cache.get(cacheId(tenantId, connectionId, storeKey));
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(cacheId(tenantId, connectionId, storeKey));
    return null;
  }
  return { found: true, capabilities: entry.capabilities };
}

function writeCache(
  tenantId: string,
  connectionId: string,
  storeKey: string,
  record: LegacyCapabilityRecord,
): void {
  cache.set(cacheId(tenantId, connectionId, storeKey), {
    tenantId,
    connectionId,
    capabilities: record.capabilities,
    expiresAt: record.expiresAt,
  });
}

function lookupKeys(
  connectionId: string,
  sessionId: string | null | undefined,
): string[] {
  const keys = [legacyCapabilityStoreKey(connectionId, sessionId)];
  if (sessionId) keys.push(connectionId);
  return keys;
}

export function rememberLegacyCapabilities(input: {
  tenantId?: string;
  connectionId: string;
  sessionId?: string | null;
  capabilities: Record<string, unknown>;
}): void {
  const tenantId = input.tenantId ?? "";
  const capabilities = sanitizeClientCapabilities(input.capabilities);
  const record: LegacyCapabilityRecord = {
    capabilities,
    expiresAt: Date.now() + LEGACY_CAPABILITY_TTL_MS,
  };
  const sessionKey = legacyCapabilityStoreKey(
    input.connectionId,
    input.sessionId,
  );
  writeCache(tenantId, input.connectionId, sessionKey, record);
  if (input.sessionId) {
    writeCache(tenantId, input.connectionId, input.connectionId, record);
  }
}

export function lookupLegacyCapabilities(input: {
  tenantId?: string;
  connectionId: string;
  sessionId?: string | null;
}): LegacyCapabilityLookup {
  const tenantId = input.tenantId ?? "";
  for (const storeKey of lookupKeys(input.connectionId, input.sessionId)) {
    const hit = readCache(tenantId, input.connectionId, storeKey);
    if (hit) return hit;
  }
  return { found: false, capabilities: {} };
}

export function clearLegacyCapabilityCache(): void {
  cache.clear();
}

async function persistKey(
  tenantId: string,
  connectionId: string,
  storeKey: string,
  record: LegacyCapabilityRecord,
): Promise<void> {
  writeCache(tenantId, connectionId, storeKey, record);
  await durable.put(tenantId, connectionId, storeKey, record);
}

export async function persistLegacyCapabilities(input: {
  tenantId: string;
  connectionId: string;
  sessionId?: string | null;
  capabilities: Record<string, unknown>;
}): Promise<void> {
  const capabilities = sanitizeClientCapabilities(input.capabilities);
  const record: LegacyCapabilityRecord = {
    capabilities,
    expiresAt: Date.now() + LEGACY_CAPABILITY_TTL_MS,
  };
  await durable.deleteExpired(Date.now());
  const sessionKey = legacyCapabilityStoreKey(
    input.connectionId,
    input.sessionId,
  );
  await persistKey(input.tenantId, input.connectionId, sessionKey, record);
  if (input.sessionId) {
    await persistKey(
      input.tenantId,
      input.connectionId,
      input.connectionId,
      record,
    );
  }
}

export async function loadLegacyCapabilities(input: {
  tenantId: string;
  connectionId: string;
  sessionId?: string | null;
}): Promise<LegacyCapabilityLookup> {
  const cached = lookupLegacyCapabilities(input);
  if (cached.found) return cached;

  await durable.deleteExpired(Date.now());
  for (const storeKey of lookupKeys(input.connectionId, input.sessionId)) {
    const row = await durable.get(
      input.tenantId,
      input.connectionId,
      storeKey,
    );
    if (!row) continue;
    const refreshed: LegacyCapabilityRecord = {
      capabilities: sanitizeClientCapabilities(row.capabilities),
      expiresAt: Date.now() + LEGACY_CAPABILITY_TTL_MS,
    };
    writeCache(input.tenantId, input.connectionId, storeKey, refreshed);
    await durable.put(
      input.tenantId,
      input.connectionId,
      storeKey,
      refreshed,
    );
    return { found: true, capabilities: refreshed.capabilities };
  }
  return { found: false, capabilities: {} };
}
