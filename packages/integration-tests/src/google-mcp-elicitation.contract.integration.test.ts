import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
  implementedUpstreamClientCapabilities,
  modernRequestHeaders,
  modernRequestMeta,
} from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import { startMockGoogleElicitationUpstream } from "./helpers/mockGoogleElicitationUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

async function postRpc(
  url: string,
  body: Record<string, unknown>,
  name?: string,
): Promise<Record<string, unknown>> {
  const method = String(body["method"]);
  const res = await fetch(url, {
    method: "POST",
    headers: modernRequestHeaders({
      method,
      ...(name != null ? { name } : {}),
    }),
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, unknown>;
}

function rpc(
  method: string,
  params: Record<string, unknown>,
  capabilities: Record<string, unknown>,
  id = 1,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...params,
      _meta: modernRequestMeta({
        clientInfo: { name: "contract", version: "0" },
        clientCapabilities: capabilities,
      }),
    },
  };
}

describe("Google MCP elicitation contract", () => {
  const stops: Array<() => Promise<void>> = [];

  after(async () => {
    for (const stop of stops) await stop();
  });

  it("returns the documented input_required approval form and accepts the retry", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);

    const first = await postRpc(
      mock.v1Url,
      rpc(
        "tools/call",
        { name: "create_event", arguments: { summary: "Architecture Review" } },
        { elicitation: { form: {} } },
      ),
      "create_event",
    );
    const result = first["result"] as Record<string, unknown>;
    assert.equal(result["resultType"], "input_required");
    const requests = result["inputRequests"] as Record<
      string,
      { method?: string; params?: { mode?: string } }
    >;
    assert.equal(requests["approval_choice"]?.method, "elicitation/create");
    assert.equal(requests["approval_choice"]?.params?.mode, "form");
    assert.equal(typeof result["requestState"], "string");

    const retry = await postRpc(
      mock.v1Url,
      rpc(
        "tools/call",
        {
          name: "create_event",
          arguments: { summary: "Architecture Review" },
          requestState: result["requestState"],
          inputResponses: {
            approval_choice: {
              action: "accept",
              content: { approval_choice: "ALLOW_ONCE" },
            },
          },
        },
        { elicitation: { form: {} } },
        2,
      ),
      "create_event",
    );
    const retryResult = retry["result"] as Record<string, unknown>;
    assert.equal(retryResult["resultType"], "complete");
    assert.match(JSON.stringify(retryResult), /event-created/);
  });

  it("returns -32021 when form elicitation is not declared", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);

    const body = await postRpc(
      mock.v1Url,
      rpc(
        "tools/call",
        { name: "create_event", arguments: { summary: "Architecture Review" } },
        {},
      ),
      "create_event",
    );
    const error = body["error"] as {
      code?: number;
      data?: { requiredCapabilities?: unknown };
    };
    assert.equal(error.code, -32021);
    assert.deepEqual(error.data?.requiredCapabilities, {
      elicitation: { form: {} },
    });
  });

  it("exposes a reduced tool list on the /mcp/v1self fallback", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);

    const v1 = await postRpc(
      mock.v1Url,
      rpc("tools/list", {}, implementedUpstreamClientCapabilities()),
    );
    const v1Self = await postRpc(
      mock.v1SelfUrl,
      rpc("tools/list", {}, implementedUpstreamClientCapabilities()),
    );
    const v1Names = (
      (v1["result"] as { tools: Array<{ name: string }> }).tools ?? []
    ).map((tool) => tool.name);
    const selfNames = (
      (v1Self["result"] as { tools: Array<{ name: string }> }).tools ?? []
    ).map((tool) => tool.name);
    assert.equal(v1Names.includes("create_event"), true);
    assert.equal(selfNames.includes("create_event"), false);
    assert.deepEqual(selfNames, ["search_events"]);
  });

  it("maps a gateway -32021 upstream rejection to a clear missing-capability tool error", async () => {
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "google-mcp-32021",
    );
    const rejectMock = await startAlwaysMissingCapabilityUpstream();
    stops.push(rejectMock.stop);
    const rejectAccess = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "google-mcp-32021-reject",
      {
        baseUrl: rejectMock.baseUrl,
        toolName: "create_event",
        inputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
        },
      },
    );

    const callRes = await client.gatewayMcp(rejectAccess.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: rejectAccess.mcpToolName,
        arguments: { summary: "Architecture Review" },
      },
    });
    const text = await callRes.text();
    assert.equal(callRes.ok, true, text);
    assert.match(text, /elicitation\.form/);
    assert.doesNotMatch(text, /Upstream tool returned error/);
  });
});

async function startAlwaysMissingCapabilityUpstream(): Promise<{
  baseUrl: string;
  stop: () => Promise<void>;
}> {
  const { createServer } = await import("node:http");
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: number;
      method?: string;
    };
    res.setHeader("content-type", "application/json");
    if (body.method === "server/discover") {
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            resultType: "complete",
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: {} },
            ttlMs: 0,
            cacheScope: "public",
          },
        }),
      );
      return;
    }
    if (body.method === "tools/list") {
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            resultType: "complete",
            tools: [{ name: "create_event", inputSchema: { type: "object" } }],
            ttlMs: 0,
            cacheScope: "private",
          },
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: {
          code: -32021,
          message:
            "Action could not be completed. This action requires user confirmation, which this client does not support.",
          data: { requiredCapabilities: { elicitation: { form: {} } } },
        },
      }),
    );
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address == null || typeof address === "string") {
        reject(new Error("bind failed"));
        return;
      }
      resolve(address.port);
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${port}/mcp`,
    stop: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
