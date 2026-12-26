import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { modernRequestHeaders, modernRequestMeta } from "@jackline/shared";
import { createApp } from "../../server/app.js";
import { createTempJacklineHomeWithGatewayToken } from "../../test/helpers.js";

function modernBody(
  method: string,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: modernRequestMeta({
        clientInfo: { name: "cli-test", version: "0" },
      }),
    },
  };
}

describe("CLI /mcp dual-era protocol", () => {
  it("keeps initialize working for older clients", async () => {
    const { paths, token } = await createTempJacklineHomeWithGatewayToken();
    const app = createApp(paths);
    try {
      const res = await app.request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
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
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        result?: { protocolVersion?: string; serverInfo?: { name?: string } };
      };
      assert.equal(body.result?.serverInfo?.name, "jackline");
    } finally {
      app.close();
    }
  });

  it("answers server/discover for 2026-07-28 clients", async () => {
    const { paths, token } = await createTempJacklineHomeWithGatewayToken();
    const app = createApp(paths);
    try {
      const res = await app.request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...modernRequestHeaders({ method: "server/discover" }),
        },
        body: JSON.stringify(modernBody("server/discover")),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        result?: {
          resultType?: string;
          supportedVersions?: string[];
          ttlMs?: number;
          cacheScope?: string;
        };
      };
      assert.equal(body.result?.resultType, "complete");
      assert.equal(body.result?.supportedVersions?.includes("2026-07-28"), true);
      assert.equal(typeof body.result?.ttlMs, "number");
      assert.equal(body.result?.cacheScope, "public");
    } finally {
      app.close();
    }
  });

  it("returns -32022 for an unsupported protocol version", async () => {
    const { paths, token } = await createTempJacklineHomeWithGatewayToken();
    const app = createApp(paths);
    try {
      const res = await app.request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...modernRequestHeaders({ method: "tools/list" }),
          "mcp-protocol-version": "1900-01-01",
        },
        body: JSON.stringify(modernBody("tools/list")),
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error?: { code?: number } };
      assert.equal(body.error?.code, -32022);
    } finally {
      app.close();
    }
  });

  it("rejects a tools/list body sent with Mcp-Method tools/call", async () => {
    const { paths, token } = await createTempJacklineHomeWithGatewayToken();
    const app = createApp(paths);
    try {
      const res = await app.request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...modernRequestHeaders({ method: "tools/list" }),
          "mcp-method": "tools/call",
        },
        body: JSON.stringify(modernBody("tools/list")),
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error?: { code?: number } };
      assert.equal(body.error?.code, -32020);
    } finally {
      app.close();
    }
  });
});
