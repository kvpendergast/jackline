import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpHttpSession, McpListedTool } from "@jackline/shared";
import { z } from "zod";

/**
 * Parse tools/call results without the SDK's object-only structuredContent
 * constraint so 2026-07-28 array/primitive structured results survive.
 */
const LooseCallToolResultSchema = z
  .object({
    content: z.array(z.unknown()).optional(),
    structuredContent: z.unknown().optional(),
    isError: z.boolean().optional(),
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const LooseListToolsResultSchema = z
  .object({
    tools: z.array(
      z
        .object({
          name: z.string(),
        })
        .passthrough(),
    ),
    nextCursor: z.string().optional(),
  })
  .passthrough();

export function asCallToolResult(raw: {
  content?: unknown;
  structuredContent?: unknown;
  isError?: unknown;
  _meta?: unknown;
  resultType?: unknown;
  inputRequests?: unknown;
  requestState?: unknown;
}): CallToolResult {
  const result = {
    content: Array.isArray(raw.content) ? raw.content : [],
  } as CallToolResult;
  if (raw.structuredContent !== undefined) {
    (result as { structuredContent?: unknown }).structuredContent =
      raw.structuredContent;
  }
  if (typeof raw.isError === "boolean") {
    result.isError = raw.isError;
  }
  if (raw._meta && typeof raw._meta === "object" && !Array.isArray(raw._meta)) {
    result._meta = raw._meta as Record<string, unknown>;
  }
  if (typeof raw.resultType === "string") {
    (result as { resultType?: string }).resultType = raw.resultType;
  }
  if (raw.inputRequests && typeof raw.inputRequests === "object") {
    (result as { inputRequests?: unknown }).inputRequests = raw.inputRequests;
  }
  if (typeof raw.requestState === "string") {
    (result as { requestState?: string }).requestState = raw.requestState;
  }
  return result;
}

export async function listLegacyTools(
  client: Client,
  params?: { cursor?: string },
): Promise<{ tools: McpListedTool[]; nextCursor?: string | undefined }> {
  const listed = await client.request(
    {
      method: "tools/list",
      ...(params?.cursor ? { params: { cursor: params.cursor } } : {}),
    },
    LooseListToolsResultSchema,
  );
  const tools: McpListedTool[] = listed.tools.map((tool) => ({
    ...tool,
    name: tool.name,
  }));
  return listed.nextCursor
    ? { tools, nextCursor: listed.nextCursor }
    : { tools };
}

export async function callLegacyTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const raw = await client.request(
    { method: "tools/call", params: { name, arguments: args } },
    LooseCallToolResultSchema,
  );
  return asCallToolResult(raw);
}

export async function callUpstreamTool(
  client: McpHttpSession,
  name: string,
  args: Record<string, unknown>,
  mrtr?: {
    inputResponses?: Record<string, unknown>;
    requestState?: string;
  },
): Promise<CallToolResult> {
  const raw = await client.callTool({
    name,
    arguments: args,
    ...(mrtr?.inputResponses ? { inputResponses: mrtr.inputResponses } : {}),
    ...(mrtr?.requestState != null ? { requestState: mrtr.requestState } : {}),
  });
  return asCallToolResult(raw);
}
