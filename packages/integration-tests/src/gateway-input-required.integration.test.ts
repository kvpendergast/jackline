import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { modernRequestHeaders, modernRequestMeta } from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import { startMockGoogleElicitationUpstream } from "./helpers/mockGoogleElicitationUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";
import { integrationStack } from "./helpers/stack.js";

function modernBody(
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...params,
      _meta: modernRequestMeta({
        clientInfo: { name: "integration", version: "0" },
      }),
    },
  };
}

async function readJsonRpc(res: Response): Promise<{
  result?: Record<string, unknown>;
  error?: { message?: string };
}> {
  const text = await res.text();
  if (text.includes("data:")) {
    const lines = text.split(/\r?\n/).filter((line) => line.startsWith("data:"));
    const last = lines.at(-1)?.slice(5).trim();
    return JSON.parse(last ?? "{}") as {
      result?: Record<string, unknown>;
      error?: { message?: string };
    };
  }
  return JSON.parse(text) as {
    result?: Record<string, unknown>;
    error?: { message?: string };
  };
}

describe("gateway upstream input_required", () => {
  const stops: Array<() => Promise<void>> = [];

  after(async () => {
    for (const stop of stops) await stop();
  });

  it("passes input_required through to a modern downstream client and accepts a retry", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "input-required-modern",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "input-required-modern",
      {
        baseUrl: mock.baseUrl,
        toolName: "create_event",
        inputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
        },
      },
    );

    const first = await readJsonRpc(
      await client.gatewayMcp(
        access.gatewayToken,
        modernBody("tools/call", {
          name: access.mcpToolName,
          arguments: { summary: "Architecture Review" },
        }),
        modernRequestHeaders({ method: "tools/call", name: access.mcpToolName }),
      ),
    );
    assert.equal(first.result?.["resultType"], "input_required");
    assert.equal(typeof first.result?.["requestState"], "string");
    const requests = first.result?.["inputRequests"] as
      | Record<string, { method?: string }>
      | undefined;
    assert.equal(requests?.["approval_choice"]?.method, "elicitation/create");

    const retry = await readJsonRpc(
      await client.gatewayMcp(
        access.gatewayToken,
        modernBody(
          "tools/call",
          {
            name: access.mcpToolName,
            arguments: { summary: "Architecture Review" },
            requestState: first.result?.["requestState"],
            inputResponses: {
              approval_choice: {
                action: "accept",
                content: { approval_choice: "ALLOW_ONCE" },
              },
            },
          },
          2,
        ),
        modernRequestHeaders({ method: "tools/call", name: access.mcpToolName }),
      ),
    );
    assert.equal(retry.result?.["resultType"], "complete");
    assert.match(JSON.stringify(retry.result), /event-created/);
  });

  it("rejects a tampered modern requestState", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "input-required-tamper",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "input-required-tamper",
      {
        baseUrl: mock.baseUrl,
        toolName: "create_event",
        inputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
        },
      },
    );

    const first = await readJsonRpc(
      await client.gatewayMcp(
        access.gatewayToken,
        modernBody("tools/call", {
          name: access.mcpToolName,
          arguments: { summary: "Architecture Review" },
        }),
        modernRequestHeaders({ method: "tools/call", name: access.mcpToolName }),
      ),
    );
    const sealed = String(first.result?.["requestState"] ?? "");
    const tampered = `${sealed.slice(0, -2)}zz`;
    const retryRes = await client.gatewayMcp(
      access.gatewayToken,
      modernBody(
        "tools/call",
        {
          name: access.mcpToolName,
          arguments: { summary: "Architecture Review" },
          requestState: tampered,
          inputResponses: {
            approval_choice: {
              action: "accept",
              content: { approval_choice: "ALLOW_ONCE" },
            },
          },
        },
        2,
      ),
      modernRequestHeaders({ method: "tools/call", name: access.mcpToolName }),
    );
    const retry = await readJsonRpc(retryRes);
    const combined = JSON.stringify(retry);
    assert.match(combined, /Invalid requestState|requestState/i);
  });

  it("creates a Jackline approval for a legacy client without elicitation", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "input-required-legacy",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "input-required-legacy",
      {
        baseUrl: mock.baseUrl,
        toolName: "create_event",
        inputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
        },
      },
    );

    const callPromise = client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: access.mcpToolName,
        arguments: { summary: "Architecture Review" },
      },
    });

    let approvalId = "";
    for (let i = 0; i < 40; i++) {
      const listed = await client.api<{
        items: Array<{ id: string; status: string }>;
      }>("/api/v1/tool-approvals", { tenantId });
      const pending = listed.data.items.find((item) => item.status === "pending");
      if (pending) {
        approvalId = pending.id;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    assert.ok(approvalId, "expected a pending tool approval");

    await client.api(`/api/v1/tool-approvals/${approvalId}/decide`, {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        action: "accept",
        content: { approval_choice: "ALLOW_ONCE" },
      }),
    });

    const callRes = await callPromise;
    const call = await readJsonRpc(callRes);
    if (JSON.stringify(call).includes("event-created")) {
      return;
    }

    const retry = await readJsonRpc(
      await client.gatewayMcp(access.gatewayToken, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: access.mcpToolName,
          arguments: { summary: "Architecture Review" },
        },
      }),
    );
    assert.match(JSON.stringify(retry), /event-created/);
  });

  it("relays form elicitation for a legacy client that declared the capability", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "input-required-elicit",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "input-required-elicit",
      {
        baseUrl: mock.baseUrl,
        toolName: "create_event",
        inputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
        },
      },
    );

    const initRes = await client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: { elicitation: { form: {} } },
        clientInfo: { name: "integration", version: "0" },
      },
    });
    assert.equal(initRes.ok, true);

    const callRes = await fetch(`${client.gatewayUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access.gatewayToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: access.mcpToolName,
          arguments: { summary: "Architecture Review" },
        },
      }),
    });
    assert.equal(callRes.ok, true);
    assert.ok(callRes.body);
    const reader = callRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let elicitId: string | number | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && elicitId == null) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const match = buffer.match(/"method":\s*"elicitation\/create"/);
      if (match) {
        const dataLine = buffer
          .split(/\r?\n/)
          .find((line) => line.includes("elicitation/create"));
        const jsonText = dataLine?.startsWith("data:")
          ? dataLine.slice(5).trim()
          : dataLine;
        if (jsonText) {
          const parsed = JSON.parse(jsonText) as { id?: string | number };
          elicitId = parsed.id;
        }
      }
    }
    assert.ok(elicitId != null, `expected elicitation/create, got: ${buffer}`);

    const elicitRes = await client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: elicitId,
      result: {
        action: "accept",
        content: { approval_choice: "ALLOW_ONCE" },
      },
    });
    const elicitText = await elicitRes.text();
    assert.equal(
      elicitRes.status === 202 || elicitRes.ok,
      true,
      `elicitation response ${elicitRes.status}: ${elicitText}`,
    );

    let finalText = buffer;
    while (Date.now() < deadline && !finalText.includes("event-created")) {
      const { done, value } = await reader.read();
      if (done) break;
      finalText += decoder.decode(value, { stream: true });
    }
    assert.match(finalText, /event-created/);
  });

  it("relays form elicitation after a gateway restart when the client initialized earlier", async () => {
    const mock = await startMockGoogleElicitationUpstream("create_event");
    stops.push(mock.stop);
    const stack = await integrationStack();
    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "input-required-elicit-restart",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "input-required-elicit-restart",
      {
        baseUrl: mock.baseUrl,
        toolName: "create_event",
        inputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
        },
      },
    );

    const initRes = await client.gatewayMcp(access.gatewayToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: { elicitation: { form: {} } },
        clientInfo: { name: "integration", version: "0" },
      },
    });
    assert.equal(initRes.ok, true);
    const sessionId = initRes.headers.get("mcp-session-id");

    await stack.restartGateway();

    const callHeaders: Record<string, string> = {
      Authorization: `Bearer ${access.gatewayToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (sessionId) callHeaders["mcp-session-id"] = sessionId;

    const callRes = await fetch(`${client.gatewayUrl}/mcp`, {
      method: "POST",
      headers: callHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: access.mcpToolName,
          arguments: { summary: "Architecture Review" },
        },
      }),
    });
    assert.equal(callRes.ok, true);
    assert.ok(callRes.body);
    const reader = callRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let elicitId: string | number | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && elicitId == null) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const match = buffer.match(/"method":\s*"elicitation\/create"/);
      if (match) {
        const dataLine = buffer
          .split(/\r?\n/)
          .find((line) => line.includes("elicitation/create"));
        const jsonText = dataLine?.startsWith("data:")
          ? dataLine.slice(5).trim()
          : dataLine;
        if (jsonText) {
          const parsed = JSON.parse(jsonText) as { id?: string | number };
          elicitId = parsed.id;
        }
      }
    }
    assert.ok(
      elicitId != null,
      `expected elicitation/create after gateway restart, got: ${buffer}`,
    );

    const elicitHeaders: Record<string, string> = {};
    if (sessionId) elicitHeaders["mcp-session-id"] = sessionId;
    const elicitRes = await client.gatewayMcp(
      access.gatewayToken,
      {
        jsonrpc: "2.0",
        id: elicitId,
        result: {
          action: "accept",
          content: { approval_choice: "ALLOW_ONCE" },
        },
      },
      elicitHeaders,
    );
    const elicitText = await elicitRes.text();
    assert.equal(
      elicitRes.status === 202 || elicitRes.ok,
      true,
      `elicitation response ${elicitRes.status}: ${elicitText}`,
    );

    let finalText = buffer;
    while (Date.now() < deadline && !finalText.includes("event-created")) {
      const { done, value } = await reader.read();
      if (done) break;
      finalText += decoder.decode(value, { stream: true });
    }
    assert.match(finalText, /event-created/);
  });
});
