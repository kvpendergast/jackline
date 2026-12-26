import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { modernRequestHeaders, modernRequestMeta } from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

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
        clientInfo: { name: "integration", version: "0" },
      }),
    },
  };
}

describe("gateway /mcp 2026-07-28", () => {
  it("initialize still succeeds for older clients", async () => {
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "gateway-mcp-2026");
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-mcp-2026-legacy",
    );

    const initRes = await client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "integration", version: "0" },
      },
    });
    assert.equal(initRes.ok, true);
  });

  it("serves server/discover and tools/list for 2026-07-28 clients", async () => {
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "gateway-mcp-2026");
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-mcp-2026-modern",
    );

    const discover = await client.gatewayMcp(
      access.gatewayToken,
      modernBody("server/discover"),
      modernRequestHeaders({ method: "server/discover" }),
    );
    const discoverText = await discover.text();
    assert.equal(discover.ok, true, discoverText);
    const discoverBody = JSON.parse(discoverText) as {
      result?: { resultType?: string; supportedVersions?: string[] };
    };
    assert.equal(discoverBody.result?.resultType, "complete");
    assert.equal(
      discoverBody.result?.supportedVersions?.includes("2026-07-28"),
      true,
    );

    const toolsList = await client.gatewayMcp(
      access.gatewayToken,
      modernBody("tools/list"),
      modernRequestHeaders({ method: "tools/list" }),
    );
    const toolsText = await toolsList.text();
    assert.equal(toolsList.ok, true, toolsText);
    const toolsBody = JSON.parse(toolsText) as {
      result?: {
        resultType?: string;
        ttlMs?: number;
        cacheScope?: string;
        tools?: Array<{ name: string }>;
      };
    };
    assert.equal(toolsBody.result?.resultType, "complete");
    assert.equal(typeof toolsBody.result?.ttlMs, "number");
    assert.equal(toolsBody.result?.cacheScope, "private");
    assert.equal(
      toolsBody.result?.tools?.some((tool) => tool.name === access.mcpToolName),
      true,
    );
  });

  it("returns -32022 for an unsupported protocol version", async () => {
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "gateway-mcp-2026");
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-mcp-2026-version",
    );

    const res = await client.gatewayMcp(
      access.gatewayToken,
      modernBody("tools/list"),
      {
        ...modernRequestHeaders({ method: "tools/list" }),
        "mcp-protocol-version": "1900-01-01",
      },
    );
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32022);
  });

  it("rejects a tools/list body sent with Mcp-Method tools/call", async () => {
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "gateway-mcp-2026");
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-mcp-2026-headers",
    );

    const res = await client.gatewayMcp(
      access.gatewayToken,
      modernBody("tools/list"),
      {
        ...modernRequestHeaders({ method: "tools/list" }),
        "mcp-method": "tools/call",
      },
    );
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32020);
  });
});
