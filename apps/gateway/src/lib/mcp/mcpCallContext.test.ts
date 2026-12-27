import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { modernRequestMeta } from "@jackline/shared";
import {
  clearLegacyCapabilityCache,
  resetDurableLegacyCapabilityStore,
} from "./legacyCapabilityCache.js";
import {
  downstreamSupportsFormElicitation,
  parseMcpCallContext,
} from "./mcpCallContext.js";

afterEach(() => {
  clearLegacyCapabilityCache();
  resetDurableLegacyCapabilityStore();
});

describe("parseMcpCallContext", () => {
  it("reads modern retry fields from tools/call params", () => {
    const context = parseMcpCallContext({
      headers: new Headers({ "mcp-protocol-version": "2026-07-28" }),
      connectionId: "conn-1",
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "create_event",
          arguments: { summary: "Review" },
          requestState: "sealed",
          inputResponses: { approval_choice: { action: "accept" } },
          _meta: modernRequestMeta({
            clientInfo: { name: "test", version: "0" },
          }),
        },
      },
    });
    assert.equal(context.era, "modern");
    assert.equal(context.requestState, "sealed");
    assert.deepEqual(context.inputResponses, {
      approval_choice: { action: "accept" },
    });
  });

  it("remembers legacy elicitation capability from initialize", () => {
    parseMcpCallContext({
      headers: new Headers(),
      connectionId: "conn-elicit",
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: { elicitation: { form: {} } },
          clientInfo: { name: "legacy", version: "0" },
        },
      },
    });
    const later = parseMcpCallContext({
      headers: new Headers(),
      connectionId: "conn-elicit",
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "create_event", arguments: {} },
      },
    });
    assert.equal(later.era, "legacy");
    assert.equal(later.legacyCapabilitiesFound, true);
    assert.equal(downstreamSupportsFormElicitation(later), true);
  });

  it("falls back to connection capabilities when tools/call sends Mcp-Session-Id", () => {
    parseMcpCallContext({
      headers: new Headers(),
      connectionId: "conn-session",
      tenantId: "tenant-session",
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: { elicitation: { form: {} } },
          clientInfo: { name: "legacy", version: "0" },
        },
      },
    });
    const later = parseMcpCallContext({
      headers: new Headers({ "mcp-session-id": "sess-1" }),
      connectionId: "conn-session",
      tenantId: "tenant-session",
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "create_event", arguments: {} },
      },
    });
    assert.equal(downstreamSupportsFormElicitation(later), true);
  });
});
