import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createApiClient } from "./helpers/fixtures.js";
import {
  metadataInputSchema,
  startMockMetadataUpstream,
} from "./helpers/mockUpstreamMetadata.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

type JsonRpcSuccess = {
  result?: {
    tools?: Array<Record<string, unknown>>;
    structuredContent?: unknown;
    content?: unknown;
  };
};

async function readJsonRpc(res: Response): Promise<JsonRpcSuccess> {
  const text = await res.text();
  assert.equal(res.ok, true, text);
  return JSON.parse(text) as JsonRpcSuccess;
}

describe("gateway tool metadata passthrough", () => {
  let stopMock: (() => Promise<void>) | undefined;

  it("re-advertises upstream tool metadata and returns structuredContent", async () => {
    const mock = await startMockMetadataUpstream("get_forecast");
    stopMock = mock.stop;

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(
      client,
      "gateway-tool-metadata",
    );
    const access = await provisionInteractiveMcpAccess(
      client,
      tenantId,
      "gateway-tool-metadata",
      {
        baseUrl: mock.baseUrl,
        toolName: mock.toolName,
        inputSchema: metadataInputSchema,
      },
    );

    const listed = await readJsonRpc(
      await client.gatewayMcp(access.gatewayToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      }),
    );
    const tool = listed.result?.tools?.find(
      (row) => row["name"] === access.mcpToolName,
    );
    assert.ok(tool, "expected namespaced tool on tools/list");
    assert.equal(tool["name"], access.mcpToolName);
    assert.equal(tool["title"], "Weather Information Provider");
    assert.deepEqual(tool["inputSchema"], metadataInputSchema);
    assert.deepEqual(tool["annotations"], {
      title: "Weather",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    assert.deepEqual(tool["icons"], [
      {
        src: "https://example.com/weather-icon.png",
        mimeType: "image/png",
        sizes: ["48x48"],
      },
    ]);
    assert.equal(
      (tool["outputSchema"] as { unevaluatedProperties?: unknown } | undefined)
        ?.unevaluatedProperties,
      false,
    );

    const called = await readJsonRpc(
      await client.gatewayMcp(access.gatewayToken, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: access.mcpToolName,
          arguments: { location: "NYC" },
        },
      }),
    );
    assert.deepEqual(called.result?.structuredContent, { temperature: 22.5 });
  });

  after(async () => {
    if (stopMock) await stopMock();
  });
});
