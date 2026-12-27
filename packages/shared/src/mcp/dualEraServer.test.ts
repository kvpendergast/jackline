import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleDualEraMcpHttp } from "./dualEraServer.js";
import { modernRequestHeaders, modernRequestMeta } from "./mcpHttp.js";
import {
  MCP_ERROR_HEADER_MISMATCH,
  MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
  MCP_ERROR_URL_ELICITATION_REQUIRED,
} from "./mcpProtocol.js";

const serverInfo = { name: "jackline", version: "0.0.0" };

function modernRequest(
  method: string,
  params: Record<string, unknown> = {},
  headerOverrides: Record<string, string> = {},
): Request {
  const name =
    typeof params["name"] === "string" ? params["name"] : undefined;
  return new Request("http://127.0.0.1/mcp", {
    method: "POST",
    headers: {
      ...modernRequestHeaders({
        method,
        ...(name != null ? { name } : {}),
      }),
      ...headerOverrides,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: modernRequestMeta({
          clientInfo: { name: "test", version: "0" },
        }),
      },
    }),
  });
}

async function handle(
  request: Request,
  handleLegacy: (request: Request, parsedBody: unknown) => Promise<Response>,
) {
  return handleDualEraMcpHttp({
    request,
    serverInfo,
    capabilities: { tools: { listChanged: true } },
    cacheScope: "private",
    handleLegacy,
  });
}

describe("handleDualEraMcpHttp", () => {
  it("answers server/discover for 2026-07-28 clients", async () => {
    const res = await handle(modernRequest("server/discover"), async () => {
      throw new Error("legacy handler should not run for discover");
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      result: {
        resultType: string;
        supportedVersions: string[];
        ttlMs: number;
        cacheScope: string;
      };
    };
    assert.equal(body.result.resultType, "complete");
    assert.equal(body.result.supportedVersions.includes("2026-07-28"), true);
    assert.equal(body.result.supportedVersions.includes("2025-11-25"), true);
    assert.equal(typeof body.result.ttlMs, "number");
    assert.equal(body.result.cacheScope, "public");
  });

  it("keeps the initialize handshake on the legacy transport", async () => {
    let sawInitialize = false;
    const res = await handle(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "legacy", version: "0" },
          },
        }),
      }),
      async (_req, body) => {
        sawInitialize = true;
        assert.equal((body as { method: string }).method, "initialize");
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { protocolVersion: "2025-11-25" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );
    assert.equal(sawInitialize, true);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { result: { protocolVersion: string } };
    assert.equal(body.result.protocolVersion, "2025-11-25");
  });

  it("returns -32022 for an unsupported protocol version", async () => {
    const res = await handle(
      modernRequest("tools/list", {}, { "mcp-protocol-version": "1900-01-01" }),
      async () => {
        throw new Error("legacy handler should not run");
      },
    );
    assert.equal(res.status, 400);
    const body = (await res.json()) as {
      error: { code: number; data: { requested: string; supported: string[] } };
    };
    assert.equal(body.error.code, MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION);
    assert.equal(body.error.data.requested, "1900-01-01");
    assert.equal(body.error.data.supported.includes("2026-07-28"), true);
  });

  it("rejects a tools/list body with Mcp-Method tools/call", async () => {
    const res = await handle(
      modernRequest("tools/list", {}, { "mcp-method": "tools/call" }),
      async () => {
        throw new Error("legacy handler should not run");
      },
    );
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: number } };
    assert.equal(body.error.code, MCP_ERROR_HEADER_MISMATCH);
  });

  it("adds resultType, ttlMs, and cacheScope to tools/list", async () => {
    const res = await handle(modernRequest("tools/list"), async () => {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { tools: [{ name: "zeta" }, { name: "alpha" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      result: {
        resultType: string;
        ttlMs: number;
        cacheScope: string;
        tools: Array<{ name: string }>;
      };
    };
    assert.equal(body.result.resultType, "complete");
    assert.equal(body.result.ttlMs, 0);
    assert.equal(body.result.cacheScope, "private");
    assert.deepEqual(
      body.result.tools.map((tool) => tool.name),
      ["alpha", "zeta"],
    );
  });

  it("rewrites URL elicitation -32042 into InputRequiredResult", async () => {
    const res = await handle(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: modernRequestHeaders({ method: "tools/call", name: "echo" }),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "echo",
            arguments: {},
            _meta: modernRequestMeta({
              clientInfo: { name: "test", version: "0" },
              clientCapabilities: { elicitation: { url: {} } },
            }),
          },
        }),
      }),
      async () => {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            error: {
              code: MCP_ERROR_URL_ELICITATION_REQUIRED,
              message: "Reconnect required",
              data: {
                elicitations: [
                  {
                    mode: "url",
                    url: "https://jackline.example.com/my-access",
                    message: "Reconnect required",
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      result: {
        resultType: string;
        inputRequests: Record<string, { method: string; params: { mode: string; url: string } }>;
      };
    };
    assert.equal(body.result.resultType, "input_required");
    const first = Object.values(body.result.inputRequests)[0];
    assert.ok(first);
    assert.equal(first.method, "elicitation/create");
    assert.equal(first.params.mode, "url");
    assert.equal(first.params.url, "https://jackline.example.com/my-access");
  });
});
