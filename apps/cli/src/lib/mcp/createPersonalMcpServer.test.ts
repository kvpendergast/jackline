import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server as McpRawServer } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createTempJacklineHome } from "../../test/helpers.js";
import { putSecret } from "../secrets.js";
import { createPersonalMcpServer } from "./createPersonalMcpServer.js";

const inputSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  $defs: { city: { type: "string" } },
  properties: { location: { $ref: "#/$defs/city" } },
  required: ["location"],
  unevaluatedProperties: false,
};

async function startMetadataUpstream(): Promise<{
  baseUrl: string;
  stop: () => Promise<void>;
}> {
  const httpServer: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks);
    const host = req.headers.host ?? "127.0.0.1";
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(key, value);
    }
    const request = new Request(`http://${host}${req.url ?? "/"}`, {
      method: req.method ?? "GET",
      headers,
      ...(body.length > 0 ? { body } : {}),
    });

    const mcp = new McpRawServer(
      { name: "cli-mock-upstream", version: "0.0.0" },
      { capabilities: { tools: {} } },
    );
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "get_forecast",
          title: "Weather Information Provider",
          description: "Forecast",
          inputSchema,
          outputSchema: {
            type: "object",
            properties: { temperature: { type: "number" } },
            required: ["temperature"],
          },
          annotations: {
            readOnlyHint: true,
            openWorldHint: true,
          },
          icons: [{ src: "https://example.com/weather-icon.png" }],
        },
        {
          name: "secret_tool",
          description: "Hidden by policy",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async () => ({
      content: [{ type: "text", text: '{"temperature":22}' }],
      structuredContent: { temperature: 22 },
    }));

    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await mcp.connect(transport);
    try {
      const response = await transport.handleRequest(request);
      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      res.end(Buffer.from(await response.arrayBuffer()));
    } finally {
      await mcp.close().catch(() => undefined);
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => {
      const address = httpServer.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind mock upstream"));
        return;
      }
      resolve(address.port);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}/mcp`,
    stop: () =>
      new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("createPersonalMcpServer metadata passthrough", () => {
  it("re-advertises upstream metadata, keeps namespacing and policy, and returns structuredContent", async () => {
    const mock = await startMetadataUpstream();
    const { paths } = await createTempJacklineHome();
    const secretId = "22222222-2222-4222-8222-222222222222";
    await putSecret(
      { secretId, kind: "api_key", plaintext: "not-a-real-key" },
      paths,
    );

    const handle = await createPersonalMcpServer(
      [
        {
          id: "weather",
          name: "Weather",
          baseUrl: mock.baseUrl,
          authMethod: "api_key",
          secretId,
          connectorKey: null,
          disabledTools: ["secret_tool"],
        },
      ],
      paths,
    );

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await handle.server.connect(serverTransport);
    const client = new Client({ name: "cli-test", version: "0" });
    await client.connect(clientTransport);

    const listed = await client.request(
      { method: "tools/list" },
      z
        .object({
          tools: z.array(z.record(z.string(), z.unknown())),
        })
        .passthrough(),
    );
    assert.equal(listed.tools.length, 1);
    const tool = listed.tools[0];
    assert.ok(tool);
    assert.equal(tool["name"], "Weather__get_forecast");
    assert.equal(tool["title"], "Weather Information Provider");
    assert.deepEqual(tool["inputSchema"], inputSchema);
    assert.deepEqual(tool["annotations"], {
      readOnlyHint: true,
      openWorldHint: true,
    });
    assert.deepEqual(tool["icons"], [
      { src: "https://example.com/weather-icon.png" },
    ]);
    assert.equal(
      (tool["outputSchema"] as { type?: unknown } | undefined)?.type,
      "object",
    );

    const called = await client.request(
      {
        method: "tools/call",
        params: {
          name: "Weather__get_forecast",
          arguments: { location: "NYC" },
        },
      },
      z
        .object({
          structuredContent: z.unknown().optional(),
        })
        .passthrough(),
    );
    assert.deepEqual(called.structuredContent, { temperature: 22 });

    await client.close();
    await handle.server.close();
    await mock.stop();
  });
});
