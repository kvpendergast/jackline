import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type MockModernUpstream = {
  baseUrl: string;
  toolName: string;
  stop: () => Promise<void>;
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

/**
 * Minimal MCP server that speaks only protocol 2026-07-28.
 * initialize is rejected so Jackline must use the modern client path.
 */
export async function startMockModernUpstreamMcp(
  toolName = "echo",
): Promise<MockModernUpstream> {
  const httpServer: Server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST") {
        sendJson(res, 405, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Method not allowed" },
        });
        return;
      }
      const body = JSON.parse(await readBody(req)) as {
        id?: string | number;
        method?: string;
        params?: { name?: string; arguments?: { message?: string } };
      };
      const id = body.id ?? null;
      if (body.method === "initialize") {
        sendJson(res, 400, {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: "initialize is not supported; use server/discover",
          },
        });
        return;
      }
      if (body.method === "server/discover") {
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: {} },
            ttlMs: 0,
            cacheScope: "public",
          },
        });
        return;
      }
      if (body.method === "tools/list") {
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            tools: [
              {
                name: toolName,
                description: "Modern mock echo tool",
                inputSchema: {
                  type: "object",
                  properties: { message: { type: "string" } },
                },
              },
            ],
            ttlMs: 0,
            cacheScope: "private",
          },
        });
        return;
      }
      if (body.method === "tools/call") {
        const message = body.params?.arguments?.message;
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            content: [
              {
                type: "text",
                text: message ? `echo:${message}` : "echo:ok",
              },
            ],
          },
        });
        return;
      }
      sendJson(res, 404, {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: "Method not found" },
      });
    } catch (err) {
      console.error("modern mock upstream request failed:", err);
      sendJson(res, 500, { error: "internal error" });
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => {
      const address = httpServer.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind modern mock upstream"));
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
