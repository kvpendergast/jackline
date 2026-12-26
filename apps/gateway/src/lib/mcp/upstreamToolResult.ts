import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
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

export function asCallToolResult(raw: {
  content?: unknown;
  structuredContent?: unknown;
  isError?: unknown;
  _meta?: unknown;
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
  return result;
}

export async function callUpstreamTool(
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
