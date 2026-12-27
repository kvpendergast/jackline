import {
  isRecord,
  MCP_ERROR_HEADER_MISMATCH,
  MCP_META_CLIENT_CAPABILITIES,
  MCP_META_CLIENT_INFO,
  MCP_META_PROTOCOL_VERSION,
  MCP_NAME_HEADER_METHODS,
  MCP_PROTOCOL_2026_07_28,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  readMeta,
  type JsonRpcRequest,
} from "./mcpProtocol.js";
import { implementedUpstreamClientCapabilities } from "./clientCapabilities.js";

const BASE64_PREFIX = "=?base64?";
const BASE64_SUFFIX = "?=";

export function encodeMcpHeaderValue(value: string): string {
  if (needsBase64Header(value)) {
    return `${BASE64_PREFIX}${Buffer.from(value, "utf8").toString("base64")}${BASE64_SUFFIX}`;
  }
  return value;
}

export function decodeMcpHeaderValue(value: string): string | null {
  if (value.startsWith(BASE64_PREFIX) && value.endsWith(BASE64_SUFFIX)) {
    const encoded = value.slice(BASE64_PREFIX.length, value.length - BASE64_SUFFIX.length);
    try {
      return Buffer.from(encoded, "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  if (needsBase64Header(value)) return null;
  return value;
}

function needsBase64Header(value: string): boolean {
  if (value.startsWith(BASE64_PREFIX) && value.endsWith(BASE64_SUFFIX)) {
    return true;
  }
  if (value.length === 0) return false;
  if (value.startsWith(" ") || value.endsWith(" ") || value.startsWith("\t") || value.endsWith("\t")) {
    return true;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09) continue;
    if (code < 0x21 || code > 0x7e) return true;
  }
  return false;
}

export type ModernRequestMeta = {
  protocolVersion: string;
  clientCapabilities: Record<string, unknown>;
  clientInfo?: Record<string, unknown>;
};

export function readModernMeta(
  request: JsonRpcRequest,
): ModernRequestMeta | { error: string } {
  const meta = readMeta(request.params);
  if (!meta) {
    return { error: "Missing required params._meta" };
  }
  const protocolVersion = meta[MCP_META_PROTOCOL_VERSION];
  if (typeof protocolVersion !== "string" || protocolVersion.length === 0) {
    return { error: "Missing required _meta io.modelcontextprotocol/protocolVersion" };
  }
  const clientCapabilities = meta[MCP_META_CLIENT_CAPABILITIES];
  if (!isRecord(clientCapabilities)) {
    return {
      error: "Missing required _meta io.modelcontextprotocol/clientCapabilities",
    };
  }
  const clientInfo = meta[MCP_META_CLIENT_INFO];
  const parsed: ModernRequestMeta = {
    protocolVersion,
    clientCapabilities,
  };
  if (isRecord(clientInfo)) parsed.clientInfo = clientInfo;
  return parsed;
}

export function requestProtocolVersionHint(
  headers: Headers,
  body: unknown,
): string | null {
  const header = headers.get("mcp-protocol-version");
  if (header) return header;
  if (!isRecord(body)) return null;
  const params = isRecord(body["params"]) ? body["params"] : undefined;
  const meta = readMeta(params);
  const fromMeta = meta?.[MCP_META_PROTOCOL_VERSION];
  return typeof fromMeta === "string" ? fromMeta : null;
}

export function isModernProtocolVersion(version: string | null): boolean {
  return version === MCP_PROTOCOL_2026_07_28;
}

export type McpProtocolEra = "modern" | "legacy";

export type DownstreamMcpProtocol = {
  era: McpProtocolEra;
  protocolVersion: string | null;
};

function initializeProtocolVersion(body: unknown): string | null {
  const rows = Array.isArray(body) ? body : [body];
  for (const row of rows) {
    if (!isRecord(row) || row["method"] !== "initialize") continue;
    const params = isRecord(row["params"]) ? row["params"] : undefined;
    const version = params?.["protocolVersion"];
    if (typeof version === "string" && version.length > 0) return version;
  }
  return null;
}

/**
 * Downstream client protocol for a gateway request. Modern era is the
 * 2026-07-28 header/_meta path; initialize-based clients are legacy.
 * Does not change negotiation — it only reports what the request declared.
 */
export function classifyDownstreamMcpProtocol(
  headers: Headers,
  body: unknown,
): DownstreamMcpProtocol {
  const hint =
    requestProtocolVersionHint(headers, body) ?? initializeProtocolVersion(body);
  if (isModernProtocolVersion(hint)) {
    return { era: "modern", protocolVersion: hint };
  }
  return { era: "legacy", protocolVersion: hint };
}

export function isSupportedProtocolVersion(version: string): boolean {
  return (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version);
}

export function mcpNameFromParams(
  method: string,
  params: Record<string, unknown> | undefined,
): string | null {
  if (!params) return null;
  if (method === "resources/read") {
    return typeof params["uri"] === "string" ? params["uri"] : null;
  }
  return typeof params["name"] === "string" ? params["name"] : null;
}

export type HeaderValidationFailure = {
  code: typeof MCP_ERROR_HEADER_MISMATCH;
  message: string;
};

export function validateModernHeaders(
  headers: Headers,
  request: JsonRpcRequest,
  meta: ModernRequestMeta,
): HeaderValidationFailure | null {
  const protocolHeader = headers.get("mcp-protocol-version");
  if (!protocolHeader) {
    return {
      code: MCP_ERROR_HEADER_MISMATCH,
      message: "Header mismatch: MCP-Protocol-Version header is required",
    };
  }
  if (protocolHeader !== meta.protocolVersion) {
    return {
      code: MCP_ERROR_HEADER_MISMATCH,
      message:
        "Header mismatch: MCP-Protocol-Version header does not match _meta protocolVersion",
    };
  }

  const methodHeader = headers.get("mcp-method");
  if (!methodHeader) {
    return {
      code: MCP_ERROR_HEADER_MISMATCH,
      message: "Header mismatch: Mcp-Method header is required",
    };
  }
  if (methodHeader !== request.method) {
    return {
      code: MCP_ERROR_HEADER_MISMATCH,
      message: `Header mismatch: Mcp-Method header value '${methodHeader}' does not match body value '${request.method}'`,
    };
  }

  if (MCP_NAME_HEADER_METHODS.has(request.method)) {
    const expected = mcpNameFromParams(request.method, request.params);
    const nameHeader = headers.get("mcp-name");
    if (!nameHeader) {
      return {
        code: MCP_ERROR_HEADER_MISMATCH,
        message: "Header mismatch: Mcp-Name header is required",
      };
    }
    const decoded = decodeMcpHeaderValue(nameHeader);
    if (decoded == null) {
      return {
        code: MCP_ERROR_HEADER_MISMATCH,
        message: "Header mismatch: Mcp-Name header contains invalid characters",
      };
    }
    if (expected == null || decoded !== expected) {
      return {
        code: MCP_ERROR_HEADER_MISMATCH,
        message: `Header mismatch: Mcp-Name header value '${decoded}' does not match body value '${expected ?? ""}'`,
      };
    }
  }

  return null;
}

export function clientSupportsUrlElicitation(
  capabilities: Record<string, unknown>,
): boolean {
  const elicitation = capabilities["elicitation"];
  if (!isRecord(elicitation)) return false;
  return isRecord(elicitation["url"]);
}

/**
 * Form elicitation is supported when the client declares `elicitation.form`
 * or the empty `elicitation: {}` object (2025 clients default empty to form).
 */
export function clientSupportsFormElicitation(
  capabilities: Record<string, unknown>,
): boolean {
  const elicitation = capabilities["elicitation"];
  if (!isRecord(elicitation)) return false;
  if (isRecord(elicitation["form"])) return true;
  return Object.keys(elicitation).length === 0;
}

export function modernRequestHeaders(input: {
  method: string;
  name?: string;
  protocolVersion?: string;
  extra?: Record<string, string>;
}): Record<string, string> {
  const protocolVersion = input.protocolVersion ?? MCP_PROTOCOL_2026_07_28;
  const headers: Record<string, string> = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    "mcp-protocol-version": protocolVersion,
    "mcp-method": input.method,
    ...(input.extra ?? {}),
  };
  if (input.name != null) {
    headers["mcp-name"] = encodeMcpHeaderValue(input.name);
  }
  return headers;
}

export function modernRequestMeta(input: {
  clientInfo: { name: string; version: string };
  clientCapabilities?: Record<string, unknown>;
  protocolVersion?: string;
}): Record<string, unknown> {
  return {
    [MCP_META_PROTOCOL_VERSION]: input.protocolVersion ?? MCP_PROTOCOL_2026_07_28,
    [MCP_META_CLIENT_INFO]: input.clientInfo,
    [MCP_META_CLIENT_CAPABILITIES]:
      input.clientCapabilities ??
      implementedUpstreamClientCapabilities(
        input.protocolVersion ?? MCP_PROTOCOL_2026_07_28,
      ),
  };
}
