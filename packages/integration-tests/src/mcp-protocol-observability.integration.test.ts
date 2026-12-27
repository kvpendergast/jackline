import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { modernRequestHeaders, modernRequestMeta } from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import { startMockUpstreamMcp } from "./helpers/mockUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

describe("MCP protocol version observability", () => {
  let stopMock: (() => Promise<void>) | undefined;

  it("persists the negotiated upstream version and records it on audit events", async () => {
    const mock = await startMockUpstreamMcp("echo");
    stopMock = mock.stop;

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "mcp-protocol-obs",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "mcp-protocol-obs",
      {
        baseUrl: mock.baseUrl,
        toolName: "echo",
        inputSchema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
      },
    );

    const listed = await client.api<{
      items: Array<{
        id: string;
        name: string;
        lastNegotiatedProtocolVersion: string | null;
        lastNegotiatedProtocolEra: string | null;
      }>;
    }>("/api/v1/servers?limit=50", { tenantId });
    const before = listed.data.items.find((row) => row.name === access.serverName);
    assert.ok(before, "expected provisioned server in list");
    assert.equal(before.lastNegotiatedProtocolVersion, null);
    assert.equal(before.lastNegotiatedProtocolEra, null);

    const callRes = await client.gatewayMcp(
      access.gatewayToken,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: access.mcpToolName,
          arguments: { message: "obs" },
          _meta: modernRequestMeta({
            clientInfo: { name: "integration", version: "0" },
          }),
        },
      },
      modernRequestHeaders({
        method: "tools/call",
        name: access.mcpToolName,
      }),
    );
    const callText = await callRes.text();
    assert.equal(callRes.ok, true, callText);

    const afterServer = await client.api<{
      lastNegotiatedProtocolVersion: string | null;
      lastNegotiatedProtocolEra: string | null;
    }>(`/api/v1/servers/${before.id}`, { tenantId });
    assert.equal(afterServer.data.lastNegotiatedProtocolEra, "legacy");
    assert.equal(
      typeof afterServer.data.lastNegotiatedProtocolVersion,
      "string",
    );
    assert.ok(afterServer.data.lastNegotiatedProtocolVersion);

    const connection = await client.api<{
      lastClientProtocolVersion: string | null;
      lastClientProtocolEra: string | null;
    }>(`/api/v1/connections/${access.connectionId}`, { tenantId });
    assert.equal(connection.data.lastClientProtocolVersion, "2026-07-28");
    assert.equal(connection.data.lastClientProtocolEra, "modern");

    const audit = await client.api<{
      items: Array<{
        toolId: string | null;
        outcome: string;
        clientProtocolVersion: string | null;
        clientProtocolEra: string | null;
        upstreamProtocolVersion: string | null;
        upstreamProtocolEra: string | null;
        serverId: string | null;
      }>;
    }>(`/api/v1/audit-events?connectionId=${access.connectionId}&limit=10`, {
      tenantId,
    });
    const allowEvent = audit.data.items.find(
      (event) => event.outcome === "allow" && event.toolId === access.toolId,
    );
    assert.ok(allowEvent, "expected allow audit event for tools/call");
    assert.equal(allowEvent.clientProtocolVersion, "2026-07-28");
    assert.equal(allowEvent.clientProtocolEra, "modern");
    assert.equal(allowEvent.serverId, before.id);
    assert.equal(
      allowEvent.upstreamProtocolVersion,
      afterServer.data.lastNegotiatedProtocolVersion,
    );
    assert.equal(allowEvent.upstreamProtocolEra, "legacy");
  });

  after(async () => {
    if (stopMock) await stopMock();
  });
});
