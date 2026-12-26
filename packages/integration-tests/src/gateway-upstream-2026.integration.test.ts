import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createApiClient } from "./helpers/fixtures.js";
import { startMockModernUpstreamMcp } from "./helpers/mockModernUpstream.js";
import { startMockUpstreamMcp } from "./helpers/mockUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

describe("gateway upstream protocol fallback", () => {
  const stops: Array<() => Promise<void>> = [];

  after(async () => {
    for (const stop of stops) await stop();
  });

  it("proxies tools/call to a 2026-07-28-only upstream", async () => {
    const mock = await startMockModernUpstreamMcp("echo");
    stops.push(mock.stop);

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "gateway-upstream-2026",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-upstream-2026",
      {
        baseUrl: mock.baseUrl,
        toolName: "echo",
        inputSchema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
      },
    );

    const callRes = await client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: access.mcpToolName,
        arguments: { message: "modern" },
      },
    });
    const callText = await callRes.text();
    assert.equal(callRes.ok, true, callText);
    assert.match(callText, /echo:modern/);
  });

  it("still proxies tools/call to a legacy initialize upstream", async () => {
    const mock = await startMockUpstreamMcp("echo");
    stops.push(mock.stop);

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "gateway-upstream-legacy",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-upstream-legacy",
      {
        baseUrl: mock.baseUrl,
        toolName: "echo",
        inputSchema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
      },
    );

    const callRes = await client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: access.mcpToolName,
        arguments: { message: "legacy" },
      },
    });
    const callText = await callRes.text();
    assert.equal(callRes.ok, true, callText);
    assert.match(callText, /echo:legacy/);
  });
});
