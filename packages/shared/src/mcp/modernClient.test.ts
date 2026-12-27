import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import { connectMcpHttpClient, type McpHttpSession } from "./modernClient.js";

async function listen(
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void,
): Promise<{ url: URL; close: () => Promise<void> }> {
  const server: Server = createServer(handler);
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind"));
        return;
      }
      resolve(address.port);
    });
  });
  return {
    url: new URL(`http://127.0.0.1:${port}/mcp`),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const legacySession: McpHttpSession = {
  era: "legacy",
  protocolVersion: "2025-11-25",
  listTools: async () => ({ tools: [{ name: "legacy_tool" }] }),
  callTool: async () => ({ content: [{ type: "text", text: "legacy" }] }),
  close: async () => undefined,
};

describe("connectMcpHttpClient", () => {
  it("uses 2026-07-28 when server/discover succeeds", async () => {
    const seen: string[] = [];
    const upstream = await listen(async (req, res) => {
      const body = JSON.parse(await readBody(req)) as { method: string; id: number };
      seen.push(body.method);
      res.setHeader("content-type", "application/json");
      if (body.method === "server/discover") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {} },
              ttlMs: 0,
              cacheScope: "public",
            },
          }),
        );
        return;
      }
      if (body.method === "tools/list") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              tools: [{ name: "modern_tool", inputSchema: { type: "object" } }],
              ttlMs: 0,
              cacheScope: "private",
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Method not found" },
        }),
      );
    });

    try {
      const session = await connectMcpHttpClient({
        url: upstream.url,
        clientInfo: { name: "jackline-test", version: "0" },
        connectLegacy: async () => {
          throw new Error("legacy fallback should not run");
        },
      });
      assert.equal(session.era, "modern");
      assert.equal(session.protocolVersion, "2026-07-28");
      const listed = await session.listTools();
      assert.equal(listed.tools[0]?.name, "modern_tool");
      assert.deepEqual(seen, ["server/discover", "tools/list"]);
      await session.close();
    } finally {
      await upstream.close();
    }
  });

  it("falls back to initialize when the server only speaks the legacy handshake", async () => {
    const upstream = await listen(async (req, res) => {
      const body = JSON.parse(await readBody(req)) as { method: string };
      res.statusCode = 400;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32000, message: `legacy rejected ${body.method}` },
          id: null,
        }),
      );
    });

    try {
      let fellBack = false;
      const session = await connectMcpHttpClient({
        url: upstream.url,
        clientInfo: { name: "jackline-test", version: "0" },
        connectLegacy: async () => {
          fellBack = true;
          return legacySession;
        },
      });
      assert.equal(fellBack, true);
      assert.equal(session.era, "legacy");
      assert.equal(session.protocolVersion, "2025-11-25");
      const listed = await session.listTools();
      assert.equal(listed.tools[0]?.name, "legacy_tool");
    } finally {
      await upstream.close();
    }
  });

  it("preserves input_required and retries with inputResponses + requestState", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const upstream = await listen(async (req, res) => {
      const body = JSON.parse(await readBody(req)) as {
        method: string;
        id: number;
        params?: Record<string, unknown>;
      };
      res.setHeader("content-type", "application/json");
      if (body.method === "server/discover") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {} },
              ttlMs: 0,
              cacheScope: "public",
            },
          }),
        );
        return;
      }
      if (body.method === "tools/call") {
        calls.push(body.params ?? {});
        const retry = body.params?.["inputResponses"];
        if (!retry) {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                resultType: "input_required",
                inputRequests: {
                  approval_choice: {
                    method: "elicitation/create",
                    params: {
                      mode: "form",
                      message: "Allow create_event?",
                      requestedSchema: {
                        type: "object",
                        required: ["approval_choice"],
                        properties: {
                          approval_choice: {
                            type: "string",
                            enum: ["ALLOW_ONCE", "DENY_ONCE"],
                            enumNames: ["Allow once", "Don't allow"],
                          },
                        },
                      },
                    },
                  },
                },
                requestState: "google-opaque-state",
              },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              content: [{ type: "text", text: "created" }],
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Method not found" },
        }),
      );
    });

    try {
      const session = await connectMcpHttpClient({
        url: upstream.url,
        clientInfo: { name: "jackline-test", version: "0" },
        connectLegacy: async () => {
          throw new Error("legacy fallback should not run");
        },
      });
      const first = await session.callTool({
        name: "create_event",
        arguments: { summary: "Architecture Review" },
      });
      assert.equal(first.resultType, "input_required");
      assert.equal(first.isError, undefined);
      assert.equal(first["requestState"], "google-opaque-state");
      assert.equal(
        (first["inputRequests"] as { approval_choice?: { method?: string } })
          ?.approval_choice?.method,
        "elicitation/create",
      );
      const second = await session.callTool({
        name: "create_event",
        arguments: { summary: "Architecture Review" },
        requestState: "google-opaque-state",
        inputResponses: {
          approval_choice: {
            action: "accept",
            content: { approval_choice: "ALLOW_ONCE" },
          },
        },
      });
      assert.equal(second.resultType, "complete");
      assert.deepEqual(second.content, [{ type: "text", text: "created" }]);
      assert.equal(calls.length, 2);
      assert.equal(calls[1]?.["requestState"], "google-opaque-state");
      assert.deepEqual(calls[1]?.["inputResponses"], {
        approval_choice: {
          action: "accept",
          content: { approval_choice: "ALLOW_ONCE" },
        },
      });
      await session.close();
    } finally {
      await upstream.close();
    }
  });

  it("surfaces -32021 MissingRequiredClientCapability with the required capability name", async () => {
    const upstream = await listen(async (req, res) => {
      const body = JSON.parse(await readBody(req)) as {
        method: string;
        id: number;
      };
      res.setHeader("content-type", "application/json");
      if (body.method === "server/discover") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {} },
              ttlMs: 0,
              cacheScope: "public",
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          error: {
            code: -32021,
            message:
              "Action could not be completed. This action requires user confirmation, which this client does not support.",
            data: {
              requiredCapabilities: { elicitation: { form: {} } },
            },
          },
        }),
      );
    });
    try {
      const session = await connectMcpHttpClient({
        url: upstream.url,
        clientInfo: { name: "jackline-test", version: "0" },
        connectLegacy: async () => {
          throw new Error("legacy fallback should not run");
        },
      });
      await assert.rejects(
        () => session.callTool({ name: "create_event", arguments: {} }),
        /elicitation\.form/,
      );
      await session.close();
    } finally {
      await upstream.close();
    }
  });

  it("does not treat HTTP 401 as a legacy server", async () => {
    const upstream = await listen((_req, res) => {
      res.statusCode = 401;
      res.end("unauthorized");
    });
    try {
      await assert.rejects(
        () =>
          connectMcpHttpClient({
            url: upstream.url,
            clientInfo: { name: "jackline-test", version: "0" },
            connectLegacy: async () => legacySession,
          }),
        /authorization failed \(401\)/,
      );
    } finally {
      await upstream.close();
    }
  });
});
