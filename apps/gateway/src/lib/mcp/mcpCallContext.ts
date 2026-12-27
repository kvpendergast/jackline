import { AsyncLocalStorage } from "node:async_hooks";
import {
  clientSupportsFormElicitation,
  isModernProtocolVersion,
  isRecord,
  readModernMeta,
  requestProtocolVersionHint,
  type JsonRpcRequest,
} from "@jackline/shared";
import {
  lookupLegacyCapabilities,
  mcpSessionIdFromHeaders,
  rememberLegacyCapabilities,
} from "./legacyCapabilityCache.js";

export type McpCallContext = {
  era: "modern" | "legacy";
  clientCapabilities: Record<string, unknown>;
  inputResponses?: Record<string, unknown>;
  requestState?: string;
  jsonRpcId?: string | number;
  method?: string;
  /** True when legacy initialize capabilities were found in cache or durable store. */
  legacyCapabilitiesFound?: boolean;
  sessionId?: string | null;
};

const storage = new AsyncLocalStorage<McpCallContext>();
const activeByConnection = new Map<string, McpCallContext>();

export function runWithMcpCallContext<T>(
  context: McpCallContext,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(context, fn);
}

export function getMcpCallContext(
  connectionId?: string,
): McpCallContext | undefined {
  return (
    storage.getStore() ??
    (connectionId ? activeByConnection.get(connectionId) : undefined)
  );
}

export function setActiveMcpCallContext(
  connectionId: string,
  context: McpCallContext,
): void {
  activeByConnection.set(connectionId, context);
}

export function clearActiveMcpCallContext(connectionId: string): void {
  activeByConnection.delete(connectionId);
}

export function parseMcpCallContext(input: {
  headers: Headers;
  body: unknown;
  connectionId: string;
  tenantId?: string;
}): McpCallContext {
  const versionHint = requestProtocolVersionHint(input.headers, input.body);
  const modern = isModernProtocolVersion(versionHint);
  const rpc = asRpc(input.body);
  const sessionId = mcpSessionIdFromHeaders(input.headers);
  const tenantId = input.tenantId ?? "";

  if (rpc?.method === "initialize" && isRecord(rpc.params)) {
    const capabilities = isRecord(rpc.params["capabilities"])
      ? rpc.params["capabilities"]
      : {};
    rememberLegacyCapabilities({
      tenantId,
      connectionId: input.connectionId,
      sessionId,
      capabilities,
    });
  }

  if (modern && rpc) {
    const meta = readModernMeta(rpc);
    const capabilities =
      "error" in meta ? {} : meta.clientCapabilities;
    const context: McpCallContext = {
      era: "modern",
      clientCapabilities: capabilities,
      method: rpc.method,
      jsonRpcId: rpc.id,
    };
    if (rpc.params && isRecord(rpc.params["inputResponses"])) {
      context.inputResponses = rpc.params["inputResponses"];
    }
    if (typeof rpc.params?.["requestState"] === "string") {
      context.requestState = rpc.params["requestState"];
    }
    return context;
  }

  const stored =
    rpc?.method === "initialize" && isRecord(rpc.params)
      ? {
          found: true,
          capabilities: isRecord(rpc.params["capabilities"])
            ? rpc.params["capabilities"]
            : {},
        }
      : lookupLegacyCapabilities({
          tenantId,
          connectionId: input.connectionId,
          sessionId,
        });

  return {
    era: "legacy",
    clientCapabilities: stored.capabilities,
    legacyCapabilitiesFound: stored.found,
    sessionId,
    ...(rpc?.method ? { method: rpc.method } : {}),
    ...(rpc?.id != null ? { jsonRpcId: rpc.id } : {}),
  };
}

export function downstreamSupportsFormElicitation(
  context: McpCallContext | undefined,
): boolean {
  if (!context) return false;
  return clientSupportsFormElicitation(context.clientCapabilities);
}

export function readInitializeLogFields(body: unknown): {
  protocolVersion: string | null;
  clientName: string | null;
  clientVersion: string | null;
  capabilityKeys: string[];
  elicitationModes: string[];
} | null {
  const rpc = asRpc(body);
  if (rpc?.method !== "initialize" || !isRecord(rpc.params)) return null;
  const params = rpc.params;
  const clientInfo = isRecord(params["clientInfo"]) ? params["clientInfo"] : {};
  const capabilities = isRecord(params["capabilities"])
    ? params["capabilities"]
    : {};
  const elicitation = isRecord(capabilities["elicitation"])
    ? capabilities["elicitation"]
    : null;
  return {
    protocolVersion:
      typeof params["protocolVersion"] === "string"
        ? params["protocolVersion"]
        : null,
    clientName: typeof clientInfo["name"] === "string" ? clientInfo["name"] : null,
    clientVersion:
      typeof clientInfo["version"] === "string" ? clientInfo["version"] : null,
    capabilityKeys: Object.keys(capabilities),
    elicitationModes: elicitation ? Object.keys(elicitation) : [],
  };
}

function asRpc(body: unknown): JsonRpcRequest | null {
  if (!isRecord(body)) return null;
  if (body["jsonrpc"] !== "2.0") return null;
  if (typeof body["method"] !== "string") return null;
  if (typeof body["id"] !== "string" && typeof body["id"] !== "number") {
    return null;
  }
  const request: JsonRpcRequest = {
    jsonrpc: "2.0",
    id: body["id"],
    method: body["method"],
  };
  if (isRecord(body["params"])) request.params = body["params"];
  return request;
}

export function isJsonRpcClientResponse(body: unknown): boolean {
  if (!isRecord(body)) return false;
  if (body["jsonrpc"] !== "2.0") return false;
  if ("method" in body) return false;
  return "result" in body || "error" in body;
}
