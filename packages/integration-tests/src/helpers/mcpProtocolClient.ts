import {
  MCP_PROTOCOL_2026_07_28,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  modernRequestHeaders,
  modernRequestMeta,
} from "@jackline/shared";
import type { ApiClient } from "./client.js";

export type McpProtocolVersion =
  (typeof MCP_SUPPORTED_PROTOCOL_VERSIONS)[number];

export function isModernMcpProtocolVersion(version: string): boolean {
  return version === MCP_PROTOCOL_2026_07_28;
}

/** Versions this process should exercise. CI sets MCP_PROTOCOL_VERSION per revision. */
export function mcpProtocolVersionsUnderTest(): McpProtocolVersion[] {
  const only = process.env["MCP_PROTOCOL_VERSION"]?.trim();
  const supported = [...MCP_SUPPORTED_PROTOCOL_VERSIONS];
  if (!only) return supported;
  if (!(supported as string[]).includes(only)) {
    throw new Error(
      `MCP_PROTOCOL_VERSION=${only} is not in MCP_SUPPORTED_PROTOCOL_VERSIONS (${supported.join(", ")})`,
    );
  }
  return [only as McpProtocolVersion];
}

export function skipMcpProtocolMatrixInCoreSuite(): boolean {
  return process.env["INTEGRATION_MCP_PROTOCOL_MATRIX"] === "skip";
}

export async function readGatewayMcpPayload(
  res: Response,
): Promise<{ status: number; text: string; body: unknown }> {
  const text = await res.text();
  const contentType = res.headers.get("content-type") ?? "";
  if (!text) return { status: res.status, text, body: null };
  if (contentType.includes("text/event-stream")) {
    return { status: res.status, text, body: parseSseJson(text) };
  }
  try {
    return { status: res.status, text, body: JSON.parse(text) as unknown };
  } catch {
    return { status: res.status, text, body: null };
  }
}

function parseSseJson(text: string): unknown {
  let last: unknown = null;
  for (const event of text.split(/\r?\n\r?\n/)) {
    const dataLines: string[] = [];
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) continue;
    try {
      last = JSON.parse(dataLines.join("\n")) as unknown;
    } catch {
      // A later event may carry the JSON-RPC body.
    }
  }
  return last;
}

export function gatewayMcpRequest(input: {
  version: string;
  id: number;
  method: string;
  params?: Record<string, unknown>;
}): { body: Record<string, unknown>; headers: Record<string, string> } {
  if (isModernMcpProtocolVersion(input.version)) {
    const params = {
      ...(input.params ?? {}),
      _meta: modernRequestMeta({
        clientInfo: { name: "integration", version: "0" },
        protocolVersion: input.version,
      }),
    };
    const name =
      typeof input.params?.["name"] === "string"
        ? input.params["name"]
        : undefined;
    return {
      body: {
        jsonrpc: "2.0",
        id: input.id,
        method: input.method,
        params,
      },
      headers: modernRequestHeaders({
        method: input.method,
        protocolVersion: input.version,
        ...(name != null ? { name } : {}),
      }),
    };
  }

  const headers: Record<string, string> = {
    "mcp-protocol-version": input.version,
  };
  return {
    body: {
      jsonrpc: "2.0",
      id: input.id,
      method: input.method,
      ...(input.params ? { params: input.params } : {}),
    },
    headers,
  };
}

export async function gatewayMcpAsVersion(
  client: ApiClient,
  token: string,
  version: string,
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<Response> {
  const request = gatewayMcpRequest({
    version,
    id,
    method,
    ...(params ? { params } : {}),
  });
  return client.gatewayMcp(token, request.body, request.headers);
}

export async function handshakeGatewayMcp(
  client: ApiClient,
  token: string,
  version: string,
): Promise<{ status: number; text: string; body: unknown }> {
  if (isModernMcpProtocolVersion(version)) {
    const res = await gatewayMcpAsVersion(
      client,
      token,
      version,
      1,
      "server/discover",
    );
    return readGatewayMcpPayload(res);
  }

  const res = await client.gatewayMcp(
    token,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "integration", version: "0" },
      },
    },
    { "mcp-protocol-version": version },
  );
  return readGatewayMcpPayload(res);
}
