import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { advertisedInputSchema } from "@jackline/shared";
import { z } from "zod";
import { advertiseMcpTools } from "./advertiseMcpTools.js";
import { asCallToolResult } from "./upstreamToolResult.js";

const inputSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  $defs: { city: { type: "string", minLength: 1 } },
  properties: {
    location: { $ref: "#/$defs/city" },
    tags: {
      type: "array",
      prefixItems: [{ type: "string" }],
      items: false,
    },
  },
  required: ["location"],
  unevaluatedProperties: false,
};

describe("advertiseMcpTools", () => {
  it("lists namespaced tools with upstream metadata and original JSON Schema", async () => {
    const server = new McpServer({ name: "jackline", version: "0.0.0" });
    server.registerTool(
      "weather__get_forecast",
      {
        title: "weather__get_forecast",
        description: "Forecast",
        inputSchema: z.object({}).passthrough(),
      },
      async () => ({
        content: [{ type: "text", text: '{"temperature":22}' }],
        structuredContent: { temperature: 22 },
      }),
    );
    advertiseMcpTools(server, [
      {
        name: "weather__get_forecast",
        title: "Weather Information Provider",
        description: "Forecast",
        inputSchema: advertisedInputSchema(inputSchema),
        outputSchema: {
          type: "object",
          properties: { temperature: { type: "number" } },
          required: ["temperature"],
          unevaluatedProperties: false,
        },
        annotations: {
          title: "Weather",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        icons: [
          {
            src: "https://example.com/weather-icon.png",
            mimeType: "image/png",
            sizes: ["48x48"],
          },
        ],
      },
    ]);

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientTransport);

    const listed = await client.request(
      { method: "tools/list" },
      z
        .object({
          tools: z.array(z.record(z.string(), z.unknown())),
        })
        .passthrough(),
    );
    const tool = listed.tools[0];
    assert.ok(tool);
    assert.equal(tool["name"], "weather__get_forecast");
    assert.equal(tool["title"], "Weather Information Provider");
    assert.deepEqual(tool["inputSchema"], inputSchema);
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
      (tool["outputSchema"] as { unevaluatedProperties?: unknown })
        .unevaluatedProperties,
      false,
    );

    const called = await client.request(
      {
        method: "tools/call",
        params: {
          name: "weather__get_forecast",
          arguments: { location: "NYC" },
        },
      },
      z
        .object({
          content: z.array(z.unknown()),
          structuredContent: z.unknown().optional(),
        })
        .passthrough(),
    );
    assert.deepEqual(called.structuredContent, { temperature: 22 });

    await client.close();
    await server.close();
  });

  it("omits tools the policy filter disables", async () => {
    const server = new McpServer({ name: "jackline", version: "0.0.0" });
    server.registerTool(
      "weather__secret",
      { inputSchema: z.object({}).passthrough() },
      async () => ({ content: [{ type: "text", text: "nope" }] }),
    );
    advertiseMcpTools(
      server,
      [
        {
          name: "weather__secret",
          inputSchema: { type: "object" },
        },
      ],
      () => false,
    );

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientTransport);
    const listed = await client.request(
      { method: "tools/list" },
      z.object({ tools: z.array(z.unknown()) }).passthrough(),
    );
    assert.deepEqual(listed.tools, []);
    await client.close();
    await server.close();
  });
});

describe("asCallToolResult", () => {
  it("keeps object and array structuredContent", () => {
    assert.deepEqual(
      asCallToolResult({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { temperature: 22 },
      }).structuredContent,
      { temperature: 22 },
    );
    assert.deepEqual(
      (
        asCallToolResult({
          content: [{ type: "text", text: "[]" }],
          structuredContent: [{ id: "1" }],
        }) as { structuredContent?: unknown }
      ).structuredContent,
      [{ id: "1" }],
    );
  });
});
