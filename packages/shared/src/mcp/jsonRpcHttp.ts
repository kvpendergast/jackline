import {
  isJsonRpcId,
  isRecord,
  type JsonRpcFailure,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcSuccess,
} from "./mcpProtocol.js";

export function parseJsonRpcRequest(body: unknown): JsonRpcRequest | null {
  if (!isRecord(body)) return null;
  if (body["jsonrpc"] !== "2.0") return null;
  if (typeof body["method"] !== "string") return null;
  if (!isJsonRpcId(body["id"])) return null;
  const request: JsonRpcRequest = {
    jsonrpc: "2.0",
    id: body["id"],
    method: body["method"],
  };
  if (isRecord(body["params"])) request.params = body["params"];
  return request;
}

export function isJsonRpcNotification(body: unknown): boolean {
  if (!isRecord(body)) return false;
  return (
    body["jsonrpc"] === "2.0" &&
    typeof body["method"] === "string" &&
    !("id" in body)
  );
}

export async function readJsonBody(request: Request): Promise<
  | { ok: true; body: unknown }
  | { ok: false }
> {
  try {
    const text = await request.text();
    if (!text) return { ok: true, body: null };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export async function readJsonRpcHttpResponse(
  response: Response,
): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    return parseSseJsonRpc(text);
  }
  if (!text) return null;
  return JSON.parse(text) as unknown;
}

export function parseSseJsonRpc(text: string): unknown {
  const events = text.split(/\r?\n\r?\n/);
  let last: unknown = null;
  for (const event of events) {
    const dataLines: string[] = [];
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    try {
      last = JSON.parse(dataLines.join("\n")) as unknown;
    } catch {
      // Ignore malformed SSE events; a later event may carry the JSON-RPC body.
    }
  }
  return last;
}

export function asJsonRpcSuccess(value: unknown): JsonRpcSuccess | null {
  if (!isRecord(value)) return null;
  if (value["jsonrpc"] !== "2.0") return null;
  if (!isJsonRpcId(value["id"])) return null;
  if (!isRecord(value["result"])) return null;
  return {
    jsonrpc: "2.0",
    id: value["id"],
    result: value["result"],
  };
}

export function asJsonRpcFailure(value: unknown): JsonRpcFailure | null {
  if (!isRecord(value)) return null;
  if (value["jsonrpc"] !== "2.0") return null;
  if (!isRecord(value["error"])) return null;
  const code = value["error"]["code"];
  const message = value["error"]["message"];
  if (typeof code !== "number" || typeof message !== "string") return null;
  const id = value["id"];
  const failure: JsonRpcFailure = {
    jsonrpc: "2.0",
    id: isJsonRpcId(id) ? id : null,
    error: { code, message },
  };
  if ("data" in value["error"]) failure.error.data = value["error"]["data"];
  return failure;
}

export function cloneRequestWithBody(
  request: Request,
  body: unknown,
  mutateHeaders?: (headers: Headers) => void,
): Request {
  const headers = new Headers(request.headers);
  mutateHeaders?.(headers);
  headers.delete("content-length");
  const init: RequestInit = {
    method: request.method,
    headers,
  };
  if (request.method !== "GET" && request.method !== "HEAD" && body != null) {
    init.body = JSON.stringify(body);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
  }
  return new Request(request.url, init);
}

export function jsonRpcIdFromBody(body: unknown): JsonRpcId | null {
  if (!isRecord(body)) return null;
  return isJsonRpcId(body["id"]) ? body["id"] : null;
}
