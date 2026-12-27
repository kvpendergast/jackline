import { AsyncLocalStorage } from "node:async_hooks";
import {
  clientSupportsFormElicitation,
  isModernProtocolVersion,
  isRecord,
  readModernMeta,
  requestProtocolVersionHint,
  type JsonRpcRequest,
} from "@jackline/shared";

export type McpCallContext = {
  era: "modern" | "legacy";
  clientCapabilities: Record<string, unknown>;
  inputResponses?: Record<string, unknown>;
  requestState?: string;
  jsonRpcId?: string | number;
  method?: string;
};

const storage = new AsyncLocalStorage<McpCallContext>();
const activeByConnection = new Map<string, McpCallContext>();

const legacyCapabilitiesByConnection = new Map<
  string,
  Record<string, unknown>
>();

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

export function rememberLegacyCapabilities(
  connectionId: string,
  capabilities: Record<string, unknown>,
): void {
  legacyCapabilitiesByConnection.set(connectionId, capabilities);
}

export function legacyCapabilitiesFor(
  connectionId: string,
): Record<string, unknown> {
  return legacyCapabilitiesByConnection.get(connectionId) ?? {};
}

export function parseMcpCallContext(input: {
  headers: Headers;
  body: unknown;
  connectionId: string;
}): McpCallContext {
  const versionHint = requestProtocolVersionHint(input.headers, input.body);
  const modern = isModernProtocolVersion(versionHint);
  const rpc = asRpc(input.body);

  if (rpc?.method === "initialize" && isRecord(rpc.params)) {
    const capabilities = isRecord(rpc.params["capabilities"])
      ? rpc.params["capabilities"]
      : {};
    rememberLegacyCapabilities(input.connectionId, capabilities);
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

  return {
    era: "legacy",
    clientCapabilities: legacyCapabilitiesFor(input.connectionId),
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
