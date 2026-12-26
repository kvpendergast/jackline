import { createServer, type Server } from "node:http";
import { Server as McpRawServer } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

export const metadataInputSchema = {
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

export type MockMetadataUpstream = {
  baseUrl: string;
  toolName: string;
  stop: () => Promise<void>;
};

/**
 * Upstream MCP server that advertises 2020-12 schemas, outputSchema,
 * annotations, icons, and structuredContent tool results.
 */
export async function startMockMetadataUpstream(
  toolName = "get_forecast",
): Promise<MockMetadataUpstream> {
  const httpServer: Server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const host = req.headers.host ?? "127.0.0.1";
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value == null) continue;
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else {
          headers.set(key, value);
        }
      }
      const request = new Request(`http://${host}${req.url ?? "/"}`, {
        method: req.method ?? "GET",
        headers,
        ...(req.method !== "GET" && req.method !== "HEAD" && body.length > 0
          ? { body }
          : {}),
      });

      const mcp = new McpRawServer(
        { name: "integration-mock-metadata-upstream", version: "0.0.0" },
        { capabilities: { tools: {} } },
      );
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
          {
            name: toolName,
            title: "Weather Information Provider",
            description: "Integration mock weather tool",
            inputSchema: metadataInputSchema,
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
        ],
      }));
      mcp.setRequestHandler(CallToolRequestSchema, async () => ({
        content: [{ type: "text", text: '{"temperature":22.5}' }],
        structuredContent: { temperature: 22.5 },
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
    } catch (err) {
      console.error("mock metadata upstream request failed:", err);
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "internal error" }));
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => {
      const address = httpServer.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind mock metadata upstream"));
        return;
      }
      resolve(address.port);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}/mcp`,
    toolName,
    stop: async () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
