/**
 * MCP protocol revision 2026-07-28 constants and JSON helpers.
 * Jackline stays dual-era: 2026-07-28 per-request metadata plus the
 * initialize handshake used by 2025-11-25 and earlier clients.
 */

export const MCP_PROTOCOL_2026_07_28 = "2026-07-28";

export const MCP_LEGACY_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
] as const;

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [
  MCP_PROTOCOL_2026_07_28,
  ...MCP_LEGACY_PROTOCOL_VERSIONS,
] as const;

export const MCP_META_PROTOCOL_VERSION =
  "io.modelcontextprotocol/protocolVersion";
export const MCP_META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
export const MCP_META_CLIENT_CAPABILITIES =
  "io.modelcontextprotocol/clientCapabilities";
export const MCP_META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

export const MCP_ERROR_PARSE = -32700;
export const MCP_ERROR_INVALID_REQUEST = -32600;
export const MCP_ERROR_METHOD_NOT_FOUND = -32601;
export const MCP_ERROR_INVALID_PARAMS = -32602;
export const MCP_ERROR_HEADER_MISMATCH = -32020;
export const MCP_ERROR_MISSING_CLIENT_CAPABILITY = -32021;
export const MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION = -32022;
export const MCP_ERROR_URL_ELICITATION_REQUIRED = -32042;

export const MCP_CACHEABLE_METHODS = new Set([
  "server/discover",
  "tools/list",
  "prompts/list",
  "resources/list",
  "resources/templates/list",
  "resources/read",
]);

export const MCP_NAME_HEADER_METHODS = new Set([
  "tools/call",
  "resources/read",
  "prompts/get",
]);

export type JsonRpcId = string | number;

export type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
};

export type JsonRpcNotification = {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
};

export type JsonRpcErrorObject = {
  code: number;
  message: string;
  data?: unknown;
};

export type JsonRpcSuccess = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: Record<string, unknown>;
};

export type JsonRpcFailure = {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
};

export type McpServerInfo = {
  name: string;
  version: string;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

export function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "string" || typeof value === "number";
}

export function readMeta(
  params: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!params) return undefined;
  const meta = params["_meta"];
  return isRecord(meta) ? meta : undefined;
}

export function jsonRpcErrorResponse(
  status: number,
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): Response {
  const error: JsonRpcErrorObject = { code, message };
  if (data !== undefined) error.data = data;
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function jsonRpcResultResponse(
  id: JsonRpcId,
  result: Record<string, unknown>,
): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
