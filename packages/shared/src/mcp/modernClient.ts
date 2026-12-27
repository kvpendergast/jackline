import {
  modernRequestHeaders,
  modernRequestMeta,
} from "./mcpHttp.js";
import {
  asJsonRpcFailure,
  asJsonRpcSuccess,
  readJsonRpcHttpResponse,
} from "./jsonRpcHttp.js";
import {
  isRecord,
  MCP_ERROR_MISSING_CLIENT_CAPABILITY,
  MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
  MCP_PROTOCOL_2026_07_28,
  type McpServerInfo,
} from "./mcpProtocol.js";
import {
  implementedUpstreamClientCapabilities,
  missingCapabilityMessage,
} from "./clientCapabilities.js";

export type McpListedTool = {
  name: string;
  description?: string | undefined;
  inputSchema?: unknown;
  [key: string]: unknown;
};

export type McpCallToolResult = {
  content?: unknown;
  isError?: boolean | undefined;
  structuredContent?: unknown;
  resultType?: string | undefined;
  [key: string]: unknown;
};

export type McpHttpSession = {
  era: "modern" | "legacy";
  /** Protocol version this session actually speaks with the upstream. */
  protocolVersion: string;
  listTools: (params?: { cursor?: string }) => Promise<{
    tools: McpListedTool[];
    nextCursor?: string | undefined;
  }>;
  callTool: (params: {
    name: string;
    arguments?: Record<string, unknown>;
    inputResponses?: Record<string, unknown>;
    requestState?: string;
  }) => Promise<McpCallToolResult>;
  close: () => Promise<void>;
};

export type ConnectMcpHttpOptions = {
  url: URL;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  clientInfo: McpServerInfo;
  connectLegacy: () => Promise<McpHttpSession>;
};

export class McpHttpAuthError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "McpHttpAuthError";
    this.status = status;
  }
}

export class McpMissingCapabilityError extends Error {
  readonly code = -32021;
  readonly requiredCapabilities: unknown;
  constructor(message: string, requiredCapabilities: unknown) {
    super(message);
    this.name = "McpMissingCapabilityError";
    this.requiredCapabilities = requiredCapabilities;
  }
}

/**
 * Dual-era Streamable HTTP client. Probes with server/discover and speaks
 * 2026-07-28 when the server supports it; otherwise falls back to the
 * initialize handshake via connectLegacy.
 */
export async function connectMcpHttpClient(
  options: ConnectMcpHttpOptions,
): Promise<McpHttpSession> {
  const probe = await probeModernEra(options);
  if (probe === "modern") {
    return createModernSession(options);
  }
  return options.connectLegacy();
}

async function probeModernEra(
  options: ConnectMcpHttpOptions,
): Promise<"modern" | "legacy"> {
  const fetchImpl = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await postModern(options, fetchImpl, {
      id: 1,
      method: "server/discover",
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`MCP era probe failed: ${message}`);
  }

  if (response.status === 401 || response.status === 403) {
    throw new McpHttpAuthError(
      response.status,
      `MCP authorization failed (${response.status})`,
    );
  }
  if (response.status >= 500) {
    throw new Error(`MCP era probe failed: HTTP ${response.status}`);
  }

  let payload: unknown = null;
  try {
    payload = await readJsonRpcHttpResponse(response);
  } catch {
    payload = null;
  }

  const success = asJsonRpcSuccess(payload);
  if (
    response.ok &&
    success &&
    Array.isArray(success.result["supportedVersions"])
  ) {
    const versions = success.result["supportedVersions"].filter(
      (value): value is string => typeof value === "string",
    );
    if (versions.includes(MCP_PROTOCOL_2026_07_28)) return "modern";
    return "legacy";
  }

  const failure = asJsonRpcFailure(payload);
  if (failure?.error.code === MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION) {
    const supported = supportedFromError(failure.error.data);
    if (supported.includes(MCP_PROTOCOL_2026_07_28)) return "modern";
    return "legacy";
  }

  // 400/404/405 without a recognized modern error identifies a legacy server.
  return "legacy";
}

function supportedFromError(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data["supported"])) return [];
  return data["supported"].filter((value): value is string => typeof value === "string");
}

function createModernSession(options: ConnectMcpHttpOptions): McpHttpSession {
  const fetchImpl = options.fetch ?? fetch;
  let nextId = 2;

  async function rpc(
    method: string,
    params: Record<string, unknown> = {},
    name?: string,
  ): Promise<Record<string, unknown>> {
    const id = nextId;
    nextId += 1;
    const response = await postModern(options, fetchImpl, {
      id,
      method,
      params,
      ...(name != null ? { name } : {}),
    });
    if (response.status === 401 || response.status === 403) {
      throw new McpHttpAuthError(
        response.status,
        `MCP authorization failed (${response.status})`,
      );
    }
    const payload = await readJsonRpcHttpResponse(response);
    const failure = asJsonRpcFailure(payload);
    if (failure) {
      if (failure.error.code === MCP_ERROR_MISSING_CLIENT_CAPABILITY) {
        const required = isRecord(failure.error.data)
          ? failure.error.data["requiredCapabilities"]
          : undefined;
        throw new McpMissingCapabilityError(
          missingCapabilityMessage({
            requiredCapabilities: required,
            upstreamMessage: failure.error.message,
          }),
          required,
        );
      }
      throw new Error(
        `MCP ${method} failed (${failure.error.code}): ${failure.error.message}`,
      );
    }
    const success = asJsonRpcSuccess(payload);
    if (!success) {
      throw new Error(`MCP ${method} returned a non-JSON-RPC response`);
    }
    return success.result;
  }

  return {
    era: "modern",
    protocolVersion: MCP_PROTOCOL_2026_07_28,
    listTools: async (params) => {
      const result = await rpc(
        "tools/list",
        params?.cursor ? { cursor: params.cursor } : {},
      );
      const tools = Array.isArray(result["tools"])
        ? result["tools"].flatMap((tool) => {
            if (!isRecord(tool) || typeof tool["name"] !== "string") return [];
            const listed: McpListedTool = { name: tool["name"], ...tool };
            if (typeof tool["description"] === "string") {
              listed.description = tool["description"];
            }
            if ("inputSchema" in tool) listed.inputSchema = tool["inputSchema"];
            return [listed];
          })
        : [];
      const listed: {
        tools: McpListedTool[];
        nextCursor?: string | undefined;
      } = { tools };
      if (typeof result["nextCursor"] === "string") {
        listed.nextCursor = result["nextCursor"];
      }
      return listed;
    },
    callTool: async (params) => {
      const rpcParams: Record<string, unknown> = {
        name: params.name,
        arguments: params.arguments ?? {},
      };
      // 2026-07-28 MRTR retry: inputResponses + requestState sit on params,
      // not inside arguments or _meta (Google Workspace MCP elicitation).
      if (params.inputResponses) rpcParams["inputResponses"] = params.inputResponses;
      if (params.requestState != null) rpcParams["requestState"] = params.requestState;
      const result = await rpc("tools/call", rpcParams, params.name);
      const callResult = result as McpCallToolResult;
      if (
        callResult.resultType !== "input_required" &&
        !Array.isArray(callResult.content)
      ) {
        callResult.content = [];
      }
      return callResult;
    },
    close: async () => undefined,
  };
}

async function postModern(
  options: ConnectMcpHttpOptions,
  fetchImpl: typeof fetch,
  rpc: {
    id: number;
    method: string;
    params?: Record<string, unknown>;
    name?: string;
  },
): Promise<Response> {
  const params = {
    ...(rpc.params ?? {}),
    _meta: modernRequestMeta({
      clientInfo: options.clientInfo,
      clientCapabilities: implementedUpstreamClientCapabilities(),
    }),
  };
  return fetchImpl(options.url, {
    method: "POST",
    headers: modernRequestHeaders({
      method: rpc.method,
      ...(rpc.name != null ? { name: rpc.name } : {}),
      extra: options.headers ?? {},
    }),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: rpc.id,
      method: rpc.method,
      params,
    }),
  });
}
