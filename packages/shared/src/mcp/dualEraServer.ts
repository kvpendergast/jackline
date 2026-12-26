import {
  clientSupportsUrlElicitation,
  isModernProtocolVersion,
  isSupportedProtocolVersion,
  readModernMeta,
  requestProtocolVersionHint,
  validateModernHeaders,
} from "./mcpHttp.js";
import {
  asJsonRpcFailure,
  asJsonRpcSuccess,
  cloneRequestWithBody,
  isJsonRpcNotification,
  jsonRpcIdFromBody,
  parseJsonRpcRequest,
  readJsonBody,
  readJsonRpcHttpResponse,
} from "./jsonRpcHttp.js";
import {
  isRecord,
  jsonRpcErrorResponse,
  jsonRpcResultResponse,
  MCP_CACHEABLE_METHODS,
  MCP_ERROR_HEADER_MISMATCH,
  MCP_ERROR_INVALID_PARAMS,
  MCP_ERROR_METHOD_NOT_FOUND,
  MCP_ERROR_MISSING_CLIENT_CAPABILITY,
  MCP_ERROR_PARSE,
  MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
  MCP_ERROR_URL_ELICITATION_REQUIRED,
  MCP_META_SERVER_INFO,
  MCP_PROTOCOL_2026_07_28,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  type JsonRpcRequest,
  type McpServerInfo,
} from "./mcpProtocol.js";

export type DualEraMcpServerOptions = {
  request: Request;
  serverInfo: McpServerInfo;
  capabilities: Record<string, unknown>;
  cacheScope: "public" | "private";
  ttlMs?: number;
  instructions?: string;
  handleLegacy: (request: Request, parsedBody: unknown) => Promise<Response>;
};

const DEFAULT_TTL_MS = 0;
const LEGACY_REWRITE_VERSION = "2025-11-25";

/**
 * Dual-era Streamable HTTP entry: 2026-07-28 requests are validated and
 * rewritten onto the existing 2025 transport; initialize-based clients pass
 * through unchanged.
 */
export async function handleDualEraMcpHttp(
  options: DualEraMcpServerOptions,
): Promise<Response> {
  const { request } = options;
  if (request.method !== "POST") {
    return options.handleLegacy(request, undefined);
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return jsonRpcErrorResponse(400, null, MCP_ERROR_PARSE, "Parse error");
  }
  const body = parsed.body;
  const versionHint = requestProtocolVersionHint(request.headers, body);
  const rpc = parseJsonRpcRequest(body);
  const initialize = isInitializeBody(body);

  if (initialize) {
    return options.handleLegacy(
      cloneRequestWithBody(request, body),
      body,
    );
  }

  if (versionHint && !isSupportedProtocolVersion(versionHint)) {
    return unsupportedVersion(jsonRpcIdFromBody(body), versionHint);
  }

  const modern =
    isModernProtocolVersion(versionHint) ||
    (rpc != null && rpc.method === "server/discover") ||
    (isJsonRpcNotification(body) && isModernProtocolVersion(versionHint));

  if (!modern) {
    return options.handleLegacy(
      cloneRequestWithBody(request, body),
      body,
    );
  }

  if (Array.isArray(body)) {
    return jsonRpcErrorResponse(
      400,
      null,
      MCP_ERROR_INVALID_PARAMS,
      "JSON-RPC batches are not supported on protocol 2026-07-28",
    );
  }

  if (isJsonRpcNotification(body)) {
    return new Response(null, { status: 202 });
  }

  if (!rpc) {
    return jsonRpcErrorResponse(
      400,
      jsonRpcIdFromBody(body),
      MCP_ERROR_INVALID_PARAMS,
      "Invalid JSON-RPC request",
    );
  }

  return handleModernRequest(options, request, rpc);
}

async function handleModernRequest(
  options: DualEraMcpServerOptions,
  request: Request,
  rpc: JsonRpcRequest,
): Promise<Response> {
  const meta = readModernMeta(rpc);
  if ("error" in meta) {
    return jsonRpcErrorResponse(
      400,
      rpc.id,
      MCP_ERROR_INVALID_PARAMS,
      meta.error,
    );
  }

  if (!isSupportedProtocolVersion(meta.protocolVersion)) {
    return unsupportedVersion(rpc.id, meta.protocolVersion);
  }
  if (meta.protocolVersion !== MCP_PROTOCOL_2026_07_28) {
    return unsupportedVersion(rpc.id, meta.protocolVersion);
  }

  const headerFailure = validateModernHeaders(request.headers, rpc, meta);
  if (headerFailure) {
    return jsonRpcErrorResponse(
      400,
      rpc.id,
      MCP_ERROR_HEADER_MISMATCH,
      headerFailure.message,
    );
  }

  if (rpc.method === "server/discover") {
    return jsonRpcResultResponse(rpc.id, discoverResult(options));
  }

  if (rpc.method === "initialize" || rpc.method === "ping") {
    return jsonRpcErrorResponse(
      404,
      rpc.id,
      MCP_ERROR_METHOD_NOT_FOUND,
      "Method not found",
    );
  }

  const rewritten = rewriteModernBodyForLegacy(rpc);
  const legacyRequest = cloneRequestWithBody(request, rewritten, (headers) => {
    headers.set("mcp-protocol-version", LEGACY_REWRITE_VERSION);
    headers.delete("mcp-session-id");
  });
  const legacyResponse = await options.handleLegacy(legacyRequest, rewritten);
  return rewriteLegacyResponseForModern(options, rpc, meta.clientCapabilities, legacyResponse);
}

function discoverResult(
  options: DualEraMcpServerOptions,
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    resultType: "complete",
    supportedVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
    capabilities: options.capabilities,
    ttlMs: options.ttlMs ?? DEFAULT_TTL_MS,
    cacheScope: "public",
    _meta: {
      [MCP_META_SERVER_INFO]: options.serverInfo,
    },
  };
  if (options.instructions) result["instructions"] = options.instructions;
  return result;
}

function rewriteModernBodyForLegacy(rpc: JsonRpcRequest): Record<string, unknown> {
  const params = { ...(rpc.params ?? {}) };
  const meta = isRecord(params["_meta"]) ? { ...params["_meta"] } : undefined;
  if (meta) {
    delete meta["io.modelcontextprotocol/protocolVersion"];
    delete meta["io.modelcontextprotocol/clientInfo"];
    delete meta["io.modelcontextprotocol/clientCapabilities"];
    delete meta["io.modelcontextprotocol/logLevel"];
    if (Object.keys(meta).length === 0) {
      delete params["_meta"];
    } else {
      params["_meta"] = meta;
    }
  }
  return {
    jsonrpc: "2.0",
    id: rpc.id,
    method: rpc.method,
    params,
  };
}

async function rewriteLegacyResponseForModern(
  options: DualEraMcpServerOptions,
  rpc: JsonRpcRequest,
  clientCapabilities: Record<string, unknown>,
  legacyResponse: Response,
): Promise<Response> {
  if (legacyResponse.status === 202) return legacyResponse;

  let payload: unknown;
  try {
    payload = await readJsonRpcHttpResponse(legacyResponse);
  } catch {
    return legacyResponse;
  }

  const failure = asJsonRpcFailure(payload);
  if (failure) {
    if (failure.error.code === MCP_ERROR_METHOD_NOT_FOUND) {
      return jsonRpcErrorResponse(
        404,
        rpc.id,
        MCP_ERROR_METHOD_NOT_FOUND,
        failure.error.message,
      );
    }
    if (failure.error.code === MCP_ERROR_URL_ELICITATION_REQUIRED) {
      return urlElicitationAsInputRequired(
        rpc,
        clientCapabilities,
        failure,
        options.serverInfo,
      );
    }
    return jsonRpcErrorResponse(
      legacyResponse.status >= 400 ? legacyResponse.status : 200,
      rpc.id,
      failure.error.code,
      failure.error.message,
      failure.error.data,
    );
  }

  const success = asJsonRpcSuccess(payload);
  if (!success) {
    return new Response(JSON.stringify(payload), {
      status: legacyResponse.status,
      headers: { "content-type": "application/json" },
    });
  }

  return jsonRpcResultResponse(
    rpc.id,
    decorateModernResult(options, rpc.method, success.result),
  );
}

function decorateModernResult(
  options: DualEraMcpServerOptions,
  method: string,
  result: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...result };
  if (typeof next["resultType"] !== "string") {
    next["resultType"] = "complete";
  }
  const meta = isRecord(next["_meta"]) ? { ...next["_meta"] } : {};
  meta[MCP_META_SERVER_INFO] = options.serverInfo;
  next["_meta"] = meta;

  if (next["resultType"] === "complete" && MCP_CACHEABLE_METHODS.has(method)) {
    if (typeof next["ttlMs"] !== "number") {
      next["ttlMs"] = options.ttlMs ?? DEFAULT_TTL_MS;
    }
    if (next["cacheScope"] !== "public" && next["cacheScope"] !== "private") {
      next["cacheScope"] = options.cacheScope;
    }
  }

  if (method === "tools/list" && Array.isArray(next["tools"])) {
    next["tools"] = [...next["tools"]].sort((a, b) => {
      const an = isRecord(a) && typeof a["name"] === "string" ? a["name"] : "";
      const bn = isRecord(b) && typeof b["name"] === "string" ? b["name"] : "";
      return an.localeCompare(bn);
    });
  }

  return next;
}

function urlElicitationAsInputRequired(
  rpc: JsonRpcRequest,
  clientCapabilities: Record<string, unknown>,
  failure: { error: { message: string; data?: unknown } },
  serverInfo: McpServerInfo,
): Response {
  if (!clientSupportsUrlElicitation(clientCapabilities)) {
    return jsonRpcErrorResponse(
      400,
      rpc.id,
      MCP_ERROR_MISSING_CLIENT_CAPABILITY,
      "URL elicitation requires the elicitation.url client capability",
      { requiredCapabilities: { elicitation: { url: {} } } },
    );
  }

  const elicitations = elicitationList(failure.error.data);
  const inputRequests: Record<string, unknown> = {};
  elicitations.forEach((elicitation, index) => {
    inputRequests[`reconnect_${index + 1}`] = {
      method: "elicitation/create",
      params: {
        mode: "url",
        url: elicitation.url,
        message: elicitation.message,
      },
    };
  });

  if (Object.keys(inputRequests).length === 0) {
    return jsonRpcErrorResponse(
      200,
      rpc.id,
      MCP_ERROR_URL_ELICITATION_REQUIRED,
      failure.error.message,
      failure.error.data,
    );
  }

  return jsonRpcResultResponse(rpc.id, {
    resultType: "input_required",
    inputRequests,
    _meta: {
      [MCP_META_SERVER_INFO]: serverInfo,
    },
  });
}

function elicitationList(
  data: unknown,
): Array<{ url: string; message: string }> {
  if (!isRecord(data) || !Array.isArray(data["elicitations"])) return [];
  const out: Array<{ url: string; message: string }> = [];
  for (const row of data["elicitations"]) {
    if (!isRecord(row)) continue;
    if (typeof row["url"] !== "string") continue;
    out.push({
      url: row["url"],
      message:
        typeof row["message"] === "string"
          ? row["message"]
          : "Additional authorization is required",
    });
  }
  return out;
}

function unsupportedVersion(
  id: string | number | null,
  requested: string,
): Response {
  return jsonRpcErrorResponse(
    400,
    id,
    MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
    "Unsupported protocol version",
    {
      supported: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
      requested,
    },
  );
}

function isInitializeBody(body: unknown): boolean {
  if (isRecord(body) && body["method"] === "initialize") return true;
  return (
    Array.isArray(body) &&
    body.some((row) => isRecord(row) && row["method"] === "initialize")
  );
}
