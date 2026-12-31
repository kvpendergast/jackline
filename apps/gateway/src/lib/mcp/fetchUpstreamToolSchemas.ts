import type { Logger } from "pino";
import {
  asJsonSchemaObject,
  firstPartyGoogleApiTools,
  pickToolAnnotations,
  pickToolIcons,
  pickToolTitle,
  type JacklineError,
  type McpToolAnnotations,
  type McpToolIcon,
} from "@jackline/shared";
import {
  connectUpstream,
  formatUpstreamError,
  loadUpstreamServer,
} from "./upstreamClient.js";

export type UpstreamToolMeta = {
  title?: string | undefined;
  description?: string | undefined;
  inputSchema: unknown;
  outputSchema?: Record<string, unknown> | undefined;
  annotations?: McpToolAnnotations | undefined;
  icons?: McpToolIcon[] | undefined;
};

type CacheEntry = {
  expiresAt: number;
  byName: Map<string, UpstreamToolMeta>;
};

const CACHE_TTL_MS = 60_000;
const schemaCache = new Map<string, CacheEntry>();

function cacheKey(tenantId: string, serverId: string): string {
  return `${tenantId}:${serverId}`;
}

function metaFromListedTool(tool: {
  title?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
  icons?: unknown;
}): UpstreamToolMeta {
  const outputSchema = asJsonSchemaObject(tool.outputSchema);
  const annotations = pickToolAnnotations(tool.annotations);
  const icons = pickToolIcons(tool.icons);
  const title = pickToolTitle(tool.title);
  const description =
    typeof tool.description === "string" ? tool.description : undefined;
  return {
    inputSchema: tool.inputSchema,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(outputSchema ? { outputSchema } : {}),
    ...(annotations ? { annotations } : {}),
    ...(icons ? { icons } : {}),
  };
}

/**
 * Fetch upstream tools/list schemas for a server (cached ~60s).
 * Failures return empty map so Jackline can still advertise allowed tools.
 */
export async function fetchUpstreamToolMeta(
  log: Logger,
  tenantId: string,
  userId: string,
  serverId: string,
): Promise<Map<string, UpstreamToolMeta>> {
  const key = cacheKey(tenantId, serverId);
  const cached = schemaCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.byName;
  }

  const server = await loadUpstreamServer(tenantId, serverId);
  if (server.isErr()) {
    log.warn(
      { err: server.error, serverId },
      "fetchUpstreamToolMeta: server lookup failed",
    );
    return new Map();
  }

  if (server.value.kind === "api") {
    const curated = firstPartyGoogleApiTools(server.value.connectorKey);
    const byName = new Map<string, UpstreamToolMeta>();
    if (curated) {
      for (const tool of curated) {
        byName.set(tool.name, {
          title: tool.annotations.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
        });
      }
    }
    schemaCache.set(key, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      byName,
    });
    return byName;
  }

  const connected = await connectUpstream(log, tenantId, userId, server.value, {
    accountSelection: "any",
  });
  if (connected.isErr()) {
    log.warn(
      { err: connected.error, serverId },
      "fetchUpstreamToolMeta: connect failed (using empty schemas)",
    );
    return new Map();
  }

  try {
    const byName = new Map<string, UpstreamToolMeta>();
    let cursor: string | undefined;
    do {
      const listed = await connected.value.client.listTools(
        cursor ? { cursor } : undefined,
      );
      for (const tool of listed.tools) {
        byName.set(tool.name, metaFromListedTool(tool));
      }
      cursor = listed.nextCursor;
    } while (cursor);

    schemaCache.set(key, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      byName,
    });

    log.debug(
      {
        serverId,
        toolCount: byName.size,
        upstreamProtocolVersion: connected.value.client.protocolVersion,
        upstreamProtocolEra: connected.value.client.era,
      },
      "fetchUpstreamToolMeta ok",
    );
    return byName;
  } catch (cause) {
    const jacklineErr: JacklineError = formatUpstreamError(cause, "list");
    log.warn({ err: jacklineErr, serverId }, "fetchUpstreamToolMeta: listTools failed");
    return new Map();
  } finally {
    await connected.value.close();
  }
}

/** Prefetch meta for many servers in parallel. */
export async function fetchUpstreamToolMetaByServer(
  log: Logger,
  tenantId: string,
  userId: string,
  serverIds: string[],
): Promise<Map<string, Map<string, UpstreamToolMeta>>> {
  const unique = [...new Set(serverIds)];
  const entries = await Promise.all(
    unique.map(async (serverId) => {
      const meta = await fetchUpstreamToolMeta(log, tenantId, userId, serverId);
      return [serverId, meta] as const;
    }),
  );
  return new Map(entries);
}
