import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { db, secrets, servers, tools, upstreamAccounts, type Tool } from "@jackline/db";
import {
  BadRequestError,
  connectMcpHttpClient,
  JacklineError,
  NotFoundError,
  NotImplementedError,
  resolveStoredOAuthAccessToken,
  upstreamSecretKind,
  type OAuthSecretLock,
  type PublicTool,
  type SyncToolsResult,
  type McpListedTool,
  type ToolHttpMethod,
  firstPartyGoogleApiTools,
  isFirstPartyGoogleApiConnector,
} from "@jackline/shared";
import { getSecretBox, secretAad } from "../../lib/secrets/secretBox.js";
import { importToolsFromOpenApi } from "./importOpenApi.js";
import { loadOAuthClientOverrideForServer } from "../oauthApps/credentials.js";
import { listAllUpstreamTools, planToolSync } from "./toolSyncPlan.js";

function toPublicTool(row: Tool): PublicTool {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    inputSchema: row.inputSchema,
    httpMethod: row.httpMethod,
    pathTemplate: row.pathTemplate,
    status: row.status,
    requiresApproval: row.requiresApproval,
    serverId: row.serverId,
    tenantId: row.tenantId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function asObjectSchema(
  schema: unknown,
): Record<string, unknown> | null {
  if (schema == null || typeof schema !== "object" || Array.isArray(schema)) {
    return null;
  }
  return schema as Record<string, unknown>;
}

function decryptPlaintext(
  row: typeof secrets.$inferSelect,
): Result<string, JacklineError> {
  const boxResult = getSecretBox();
  if (boxResult.isErr()) return err(boxResult.error);
  const decrypted = boxResult.value.decrypt(
    { ciphertext: row.ciphertext, nonce: row.nonce, keyVersion: row.keyVersion },
    secretAad({
      tenantId: row.tenantId,
      kind: row.kind,
      serverId: row.serverId,
      userId: row.userId,
      connectionId: row.connectionId,
    }),
  );
  if (decrypted.isErr()) return err(decrypted.error);
  return ok(new TextDecoder().decode(decrypted.value));
}

/**
 * Same row lock as the gateway: serialize refreshes of one rotating refresh
 * token and persist the rotated pair inside the lock.
 */
function lockSecretRow(row: typeof secrets.$inferSelect): OAuthSecretLock {
  return (fn) =>
    db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(secrets)
        .where(eq(secrets.id, row.id))
        .for("update")
        .limit(1);
      if (!locked) throw new Error("secret row no longer exists");
      const current = decryptPlaintext(locked);
      if (current.isErr()) throw current.error;
      return fn(current.value, async (plaintext) => {
        const boxResult = getSecretBox();
        if (boxResult.isErr()) throw boxResult.error;
        const encrypted = boxResult.value.encrypt(
          new TextEncoder().encode(plaintext),
          secretAad({
            tenantId: locked.tenantId,
            kind: locked.kind,
            serverId: locked.serverId,
            userId: locked.userId,
            connectionId: locked.connectionId,
          }),
        );
        if (encrypted.isErr()) throw encrypted.error;
        await tx
          .update(secrets)
          .set({
            ciphertext: encrypted.value.ciphertext,
            nonce: encrypted.value.nonce,
            keyVersion: encrypted.value.keyVersion,
            updatedAt: new Date(),
          })
          .where(eq(secrets.id, locked.id));
      });
    });
}

async function resolveUpstreamBearer(
  authMethod: "api_key" | "oauth" | "mtls",
  plaintext: string,
  secretRow: typeof secrets.$inferSelect,
): Promise<Result<string, JacklineError>> {
  if (authMethod === "api_key") {
    return ok(plaintext);
  }
  if (authMethod === "oauth") {
    const token = await resolveStoredOAuthAccessToken({
      key: secretRow.id,
      plaintext,
      withLock: lockSecretRow(secretRow),
      // Shared OAuth app: refresh with the app's current (possibly rotated) secret.
      ...(secretRow.serverId
        ? {
            clientOverride: () =>
              loadOAuthClientOverrideForServer(
                secretRow.tenantId,
                secretRow.serverId!,
              ),
          }
        : {}),
    });
    if (token.isErr()) return err(token.error);
    return ok(token.value.accessToken);
  }
  return err(new NotImplementedError("Upstream mTLS auth is not supported yet"));
}

async function decryptSecretRow(
  secretRow: typeof secrets.$inferSelect,
): Promise<
  Result<{ plaintext: string; row: typeof secrets.$inferSelect }, JacklineError>
> {
  const boxResult = getSecretBox();
  if (boxResult.isErr()) return err(boxResult.error);

  const aad = secretAad({
    tenantId: secretRow.tenantId,
    kind: secretRow.kind,
    serverId: secretRow.serverId,
    userId: secretRow.userId,
    connectionId: secretRow.connectionId,
  });

  const decrypted = boxResult.value.decrypt(
    {
      ciphertext: secretRow.ciphertext,
      nonce: secretRow.nonce,
      keyVersion: secretRow.keyVersion,
    },
    aad,
  );
  if (decrypted.isErr()) return err(decrypted.error);

  return ok({
    plaintext: new TextDecoder().decode(decrypted.value),
    row: secretRow,
  });
}

/**
 * Tool catalog sync uses the acting admin's personal credential when present
 * (subject_required / My Access Connect). Falls back to the org shared secret.
 */
async function loadSyncSecret(
  tenantId: string,
  serverId: string,
  userId: string,
  authMethod: "api_key" | "oauth" | "mtls",
): Promise<
  Result<{ plaintext: string; row: typeof secrets.$inferSelect }, JacklineError>
> {
  if (authMethod === "mtls") {
    return err(new NotImplementedError("Upstream mTLS auth is not supported yet"));
  }

  const kind = upstreamSecretKind(authMethod);
  const personalRows = await db
    .select({ secret: secrets, isDefault: upstreamAccounts.isDefault })
    .from(secrets)
    .leftJoin(
      upstreamAccounts,
      eq(upstreamAccounts.id, secrets.upstreamAccountId),
    )
    .where(
      and(
        eq(secrets.tenantId, tenantId),
        eq(secrets.serverId, serverId),
        eq(secrets.kind, kind),
        eq(secrets.userId, userId),
        isNull(secrets.connectionId),
      ),
    )
    .orderBy(desc(upstreamAccounts.isDefault), desc(secrets.updatedAt))
    .limit(1);
  const personal = personalRows[0]?.secret;

  if (personal) return decryptSecretRow(personal);

  const [shared] = await db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.tenantId, tenantId),
        eq(secrets.serverId, serverId),
        eq(secrets.kind, kind),
        isNull(secrets.userId),
        isNull(secrets.connectionId),
      ),
    )
    .limit(1);

  if (shared) return decryptSecretRow(shared);

  return err(
    new BadRequestError(
      "Connect this server in My Access (or add a shared credential), then sync tools",
    ),
  );
}

async function upsertImportedTools(
  log: Logger,
  tenantId: string,
  serverId: string,
  imported: Array<{
    name: string;
    description: string | null;
    inputSchema: Record<string, unknown> | null;
    httpMethod?: ToolHttpMethod | null;
    pathTemplate?: string | null;
  }>,
): Promise<Result<SyncToolsResult, JacklineError>> {
  const existing = await db
    .select()
    .from(tools)
    .where(and(eq(tools.tenantId, tenantId), eq(tools.serverId, serverId)));

  const plan = planToolSync(existing, imported);
  let created = 0;
  let updated = 0;
  const resultRows: Tool[] = [];

  for (const item of plan.toCreate) {
    const [row] = await db
      .insert(tools)
      .values({
        name: item.name,
        description: item.description,
        inputSchema: item.inputSchema,
        httpMethod: item.httpMethod ?? null,
        pathTemplate: item.pathTemplate ?? null,
        status: "needs_review",
        serverId,
        tenantId,
      })
      .returning();
    if (row) {
      created += 1;
      resultRows.push(row);
    }
  }

  const foundById = new Map(existing.map((row) => [row.id, row]));
  for (const { id, item } of plan.toUpdate) {
    const found = foundById.get(id)!;
    const [row] = await db
      .update(tools)
      .set({
        description: item.description,
        inputSchema: item.inputSchema,
        httpMethod: item.httpMethod ?? found.httpMethod,
        pathTemplate: item.pathTemplate ?? found.pathTemplate,
        updatedAt: new Date(),
      })
      .where(eq(tools.id, id))
      .returning();
    if (row) {
      updated += 1;
      resultRows.push(row);
    }
  }

  let removed = 0;
  if (plan.toDisable.length > 0) {
    await db
      .update(tools)
      .set({ status: "disabled", updatedAt: new Date() })
      .where(
        and(
          eq(tools.tenantId, tenantId),
          eq(tools.serverId, serverId),
          inArray(tools.id, plan.toDisable),
        ),
      );
    removed = plan.toDisable.length;
  }

  await db
    .update(servers)
    .set({ health: "healthy", updatedAt: new Date() })
    .where(eq(servers.id, serverId));

  log.info(
    {
      serverId,
      tenantId,
      discovered: imported.length,
      created,
      updated,
      removed,
    },
    "syncToolsFromUpstream ok",
  );

  return ok({
    discovered: imported.length,
    created,
    updated,
    removed,
    tools: resultRows.map(toPublicTool),
  });
}

async function syncMcpTools(
  log: Logger,
  tenantId: string,
  userId: string,
  server: typeof servers.$inferSelect,
): Promise<Result<SyncToolsResult, JacklineError>> {
  const secret = await loadSyncSecret(
    tenantId,
    server.id,
    userId,
    server.authMethod,
  );
  if (secret.isErr()) return err(secret.error);

  const bearer = await resolveUpstreamBearer(
    server.authMethod,
    secret.value.plaintext,
    secret.value.row,
  );
  if (bearer.isErr()) return err(bearer.error);

  let baseUrl: URL;
  try {
    baseUrl = new URL(server.baseUrl);
  } catch {
    return err(new BadRequestError(`Invalid server baseUrl: ${server.baseUrl}`));
  }

  let listed: { tools: McpListedTool[] };
  let closeClient: (() => Promise<void>) | undefined;
  try {
    const client = await connectMcpHttpClient({
      url: baseUrl,
      headers: { Authorization: `Bearer ${bearer.value}` },
      clientInfo: { name: "jackline-api-sync", version: "0.0.0" },
      connectLegacy: async () => {
        const transport = new StreamableHTTPClientTransport(baseUrl, {
          requestInit: {
            headers: { Authorization: `Bearer ${bearer.value}` },
          },
        });
        const sdkClient = new Client({
          name: "jackline-api-sync",
          version: "0.0.0",
        });
        try {
          await sdkClient.connect(transport as unknown as Transport);
        } catch (cause) {
          await sdkClient.close().catch(() => undefined);
          await transport.close().catch(() => undefined);
          throw cause;
        }
        return {
          era: "legacy" as const,
          protocolVersion: transport.protocolVersion ?? "2025-11-25",
          listTools: async (params) =>
            sdkClient.listTools(
              params?.cursor ? { cursor: params.cursor } : undefined,
            ),
          callTool: async (call) =>
            sdkClient.callTool({
              name: call.name,
              arguments: call.arguments ?? {},
            }),
          close: async () => {
            await sdkClient.close().catch(() => undefined);
            await transport.close().catch(() => undefined);
          },
        };
      },
    });
    closeClient = client.close;
    try {
      await db
        .update(servers)
        .set({
          lastNegotiatedProtocolVersion: client.protocolVersion,
          lastNegotiatedProtocolEra: client.era,
        })
        .where(and(eq(servers.id, server.id), eq(servers.tenantId, tenantId)));
    } catch (cause) {
      log.warn(
        { err: cause, serverId: server.id, tenantId },
        "syncMcpTools failed to persist negotiated protocol version",
      );
    }
    listed = {
      tools: await listAllUpstreamTools((cursor) =>
        client.listTools(cursor ? { cursor } : undefined),
      ),
    };
  } catch (cause) {
    const detail =
      cause instanceof Error ? cause.message : "upstream tools/list failed";
    log.warn({ err: cause, serverId: server.id, tenantId }, "syncMcpTools failed");
    await db
      .update(servers)
      .set({ health: "unhealthy", updatedAt: new Date() })
      .where(eq(servers.id, server.id));
    return err(new JacklineError("INTERNAL", `Upstream tools/list failed: ${detail}`));
  } finally {
    await closeClient?.().catch(() => undefined);
  }

  return upsertImportedTools(
    log,
    tenantId,
    server.id,
    listed.tools.map((upstream) => ({
      name: upstream.name,
      description: upstream.description?.trim() || null,
      inputSchema: asObjectSchema(upstream.inputSchema),
      httpMethod: null,
      pathTemplate: null,
    })),
  );
}

async function syncFirstPartyGoogleApiTools(
  log: Logger,
  tenantId: string,
  server: typeof servers.$inferSelect,
): Promise<Result<SyncToolsResult, JacklineError>> {
  const curated = firstPartyGoogleApiTools(server.connectorKey);
  if (!curated) {
    return err(new BadRequestError("Unknown first-party Google API connector"));
  }
  return upsertImportedTools(
    log,
    tenantId,
    server.id,
    curated.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      httpMethod: tool.httpMethod,
      pathTemplate: tool.pathTemplate,
    })),
  );
}

/** Seed curated tools after a catalog create so Sync is optional. */
export async function seedFirstPartyGoogleApiTools(
  log: Logger,
  tenantId: string,
  server: typeof servers.$inferSelect,
): Promise<Result<SyncToolsResult, JacklineError>> {
  return syncFirstPartyGoogleApiTools(log, tenantId, server);
}

async function syncOpenApiTools(
  log: Logger,
  tenantId: string,
  server: typeof servers.$inferSelect,
): Promise<Result<SyncToolsResult, JacklineError>> {
  if (!server.docsUrl) {
    return err(
      new BadRequestError(
        "Set docsUrl to an OpenAPI JSON URL before syncing an API server",
      ),
    );
  }

  let res: Response;
  try {
    res = await fetch(server.docsUrl, {
      headers: { Accept: "application/json" },
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "network error";
    await db
      .update(servers)
      .set({ health: "unhealthy", updatedAt: new Date() })
      .where(eq(servers.id, server.id));
    return err(
      new JacklineError("INTERNAL", `Failed to fetch OpenAPI docs: ${detail}`),
    );
  }

  const text = await res.text();
  if (!res.ok) {
    await db
      .update(servers)
      .set({ health: "unhealthy", updatedAt: new Date() })
      .where(eq(servers.id, server.id));
    return err(
      new JacklineError(
        "INTERNAL",
        `OpenAPI docs fetch → ${res.status}: ${text.slice(0, 200)}`,
      ),
    );
  }

  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return err(
      new BadRequestError("OpenAPI docsUrl must return JSON (YAML not supported yet)"),
    );
  }

  const imported = importToolsFromOpenApi(document);
  if (imported.isErr()) return err(imported.error);

  log.info(
    { serverId: server.id, count: imported.value.length },
    "imported OpenAPI operations",
  );

  return upsertImportedTools(log, tenantId, server.id, imported.value);
}

/**
 * Discover tools from an upstream MCP server or OpenAPI document and upsert
 * into the Jackline catalog. New tools land as `needs_review`.
 */
export async function syncToolsFromUpstream(
  log: Logger,
  tenantId: string,
  userId: string,
  serverId: string,
): Promise<Result<SyncToolsResult, JacklineError>> {
  const [server] = await db
    .select()
    .from(servers)
    .where(and(eq(servers.id, serverId), eq(servers.tenantId, tenantId)))
    .limit(1);

  if (!server) {
    return err(new NotFoundError("Server not found"));
  }

  if (server.kind === "mcp") {
    return syncMcpTools(log, tenantId, userId, server);
  }

  if (server.kind === "api") {
    if (isFirstPartyGoogleApiConnector(server.connectorKey)) {
      return syncFirstPartyGoogleApiTools(log, tenantId, server);
    }
    return syncOpenApiTools(log, tenantId, server);
  }

  return err(
    new NotImplementedError(
      `Tool sync is not supported for server kind "${server.kind}"`,
    ),
  );
}
