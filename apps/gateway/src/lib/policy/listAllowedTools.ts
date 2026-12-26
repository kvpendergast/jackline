import {
  advertisedInputSchema,
  appendAccountDescription,
  asJsonSchemaObject,
  formatMcpToolName,
  injectAccountJsonSchema,
  listAccountsToolName,
  type AdvertisedMcpTool,
  type McpToolAnnotations,
  type McpToolIcon,
  type UpstreamAccountRef,
} from "@jackline/shared";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import { getAllowedTools } from "@jackline/policy";
import type { JacklineError } from "@jackline/shared";
import {
  loadConnectionToolPermissions,
  type ConnectionToolRecord,
} from "./loadToolPermissions.js";
import { z } from "zod";
import {
  fetchUpstreamToolMetaByServer,
  type UpstreamToolMeta,
} from "../mcp/fetchUpstreamToolSchemas.js";
import { listUpstreamAccountsByServer } from "../mcp/upstreamAccounts.js";
import {
  jsonSchemaToZod,
  passthroughArgsSchema,
} from "../mcp/jsonSchemaToZod.js";

export type AllowedMcpTool = {
  /** MCP-facing name (unique among allowed tools for this connection). */
  name: string;
  title?: string;
  description: string;
  /** Zod schema used by the SDK to validate tools/call arguments. */
  inputSchema: z.ZodType;
  /** Original JSON Schema advertised on tools/list (2020-12 keywords kept). */
  jsonInputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  icons?: McpToolIcon[];
  /** Internal Jackline tool id for later tools/call. Empty for synthetic tools. */
  toolId: string;
  serverId: string;
  synthetic?: "list_accounts";
};

/** Always `serverName__toolName` so clients can distinguish shared upstream names. */
export function mcpToolName(
  tool: Pick<ConnectionToolRecord, "name" | "serverName">,
): string {
  return formatMcpToolName(tool.serverName, tool.name);
}

function descriptionFor(
  tool: ConnectionToolRecord,
  meta: UpstreamToolMeta | undefined,
  accounts: UpstreamAccountRef[],
): string {
  const base = tool.description?.trim()
    ? tool.description.trim()
    : meta?.description?.trim()
      ? meta.description.trim()
      : `${tool.serverName}: ${tool.name}`;
  return appendAccountDescription(base, accounts);
}

function rawInputSchema(
  tool: ConnectionToolRecord,
  meta: UpstreamToolMeta | undefined,
): unknown {
  return tool.inputSchema ?? meta?.inputSchema ?? null;
}

function schemaFor(
  tool: ConnectionToolRecord,
  meta: UpstreamToolMeta | undefined,
  accounts: UpstreamAccountRef[],
): z.ZodType {
  const raw = rawInputSchema(tool, meta);
  const injected = injectAccountJsonSchema(raw, accounts);
  if (injected && typeof injected === "object") return jsonSchemaToZod(injected);
  if (accounts.length >= 2) {
    return jsonSchemaToZod(injectAccountJsonSchema({ type: "object", properties: {} }, accounts));
  }
  return passthroughArgsSchema;
}

function jsonSchemaFor(
  tool: ConnectionToolRecord,
  meta: UpstreamToolMeta | undefined,
  accounts: UpstreamAccountRef[],
): Record<string, unknown> {
  const injected = injectAccountJsonSchema(rawInputSchema(tool, meta), accounts);
  return advertisedInputSchema(injected);
}

export function advertisedAllowedTool(tool: AllowedMcpTool): AdvertisedMcpTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.jsonInputSchema,
    ...(tool.title ? { title: tool.title } : {}),
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    ...(tool.icons ? { icons: tool.icons } : {}),
  };
}

export async function listAllowedMcpTools(
  log: Logger,
  tenantId: string,
  connectionId: string,
  userId: string,
): Promise<Result<AllowedMcpTool[], JacklineError>> {
  const loaded = await loadConnectionToolPermissions(
    log,
    tenantId,
    connectionId,
  );
  if (loaded.isErr()) return err(loaded.error);

  const allowedIds = getAllowedTools(loaded.value);
  if (allowedIds.isErr()) return err(allowedIds.error);

  const allowedIdSet = new Set(allowedIds.value);
  const byId = new Map<string, ConnectionToolRecord>();
  for (const record of loaded.value) {
    if (!allowedIdSet.has(record.id)) continue;
    if (!byId.has(record.id)) {
      byId.set(record.id, record);
    }
  }

  const allowedRecords = [...byId.values()];

  // Fetch upstream metadata for every allowed server so tools/list can
  // re-advertise outputSchema, annotations, icons, and 2020-12 schemas.
  const metaByServer =
    allowedRecords.length > 0
      ? await fetchUpstreamToolMetaByServer(
          log,
          tenantId,
          userId,
          allowedRecords.map((t) => t.serverId),
        )
      : new Map<string, Map<string, UpstreamToolMeta>>();

  const accountsByServer = await listUpstreamAccountsByServer(
    tenantId,
    userId,
    [...new Set(allowedRecords.map((tool) => tool.serverId))],
  );

  const mcpTools: AllowedMcpTool[] = allowedRecords.map((tool) => {
    const meta = metaByServer.get(tool.serverId)?.get(tool.name);
    const accounts = accountsByServer.get(tool.serverId) ?? [];
    const advertised: AllowedMcpTool = {
      name: mcpToolName(tool),
      description: descriptionFor(tool, meta, accounts),
      inputSchema: schemaFor(tool, meta, accounts),
      jsonInputSchema: jsonSchemaFor(tool, meta, accounts),
      toolId: tool.id,
      serverId: tool.serverId,
    };
    if (meta?.title) advertised.title = meta.title;
    else advertised.title = advertised.name;
    const outputSchema = asJsonSchemaObject(meta?.outputSchema);
    if (outputSchema) advertised.outputSchema = outputSchema;
    if (meta?.annotations) advertised.annotations = meta.annotations;
    if (meta?.icons) advertised.icons = meta.icons;
    return advertised;
  });

  const serversWithChoice = new Map<string, string>();
  for (const tool of allowedRecords) {
    if ((accountsByServer.get(tool.serverId) ?? []).length >= 2) {
      serversWithChoice.set(tool.serverId, tool.serverName);
    }
  }
  for (const [serverId, serverName] of serversWithChoice) {
    const accounts = accountsByServer.get(serverId) ?? [];
    mcpTools.push({
      name: listAccountsToolName(serverName),
      title: listAccountsToolName(serverName),
      description: appendAccountDescription(
        `List the accounts connected to ${serverName}. Use a label or email as the account argument on other ${serverName} tools.`,
        accounts,
      ),
      inputSchema: z.object({}),
      jsonInputSchema: { type: "object", additionalProperties: false },
      toolId: "",
      serverId,
      synthetic: "list_accounts",
    });
  }

  log.info(
    {
      connectionId,
      tenantId,
      toolCount: mcpTools.length,
      storedSchemas: allowedRecords.filter((t) => t.inputSchema).length,
    },
    "listAllowedMcpTools",
  );

  return ok(mcpTools);
}
