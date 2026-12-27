import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type MockGoogleElicitationUpstream = {
  baseUrl: string;
  v1Url: string;
  v1SelfUrl: string;
  toolName: string;
  calls: Array<Record<string, unknown>>;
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

const GOOGLE_STATE = '{"elicitationId":"elicit-1","requestBinding":"bind-1"}';

/**
 * Fake 2026-07-28 upstream that mimics Google Workspace write-tool elicitation.
 */
export async function startMockGoogleElicitationUpstream(
  toolName = "create_event",
): Promise<MockGoogleElicitationUpstream> {
  const calls: Array<Record<string, unknown>> = [];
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
        params?: Record<string, unknown>;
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
      const path = req.url ?? "/";
      const v1Self = path.includes("/mcp/v1self");
      if (body.method === "tools/list") {
        const tools = v1Self
          ? [
              {
                name: "search_events",
                description: "Search calendar events",
                inputSchema: {
                  type: "object",
                  properties: { query: { type: "string" } },
                },
              },
            ]
          : [
              {
                name: toolName,
                description: "Create a calendar event",
                inputSchema: {
                  type: "object",
                  properties: { summary: { type: "string" } },
                },
              },
              {
                name: "search_events",
                description: "Search calendar events",
                inputSchema: {
                  type: "object",
                  properties: { query: { type: "string" } },
                },
              },
            ];
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            tools,
            ttlMs: 0,
            cacheScope: "private",
          },
        });
        return;
      }
      if (body.method === "tools/call") {
        calls.push(body.params ?? {});
        const meta = body.params?.["_meta"];
        const capabilities =
          meta && typeof meta === "object" && !Array.isArray(meta)
            ? (meta as Record<string, unknown>)[
                "io.modelcontextprotocol/clientCapabilities"
              ]
            : undefined;
        const elicitation =
          capabilities &&
          typeof capabilities === "object" &&
          !Array.isArray(capabilities)
            ? (capabilities as Record<string, unknown>)["elicitation"]
            : undefined;
        const declaresForm =
          elicitation != null &&
          typeof elicitation === "object" &&
          !Array.isArray(elicitation);
        if (!declaresForm) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32021,
              message:
                "Action could not be completed. This action requires user confirmation, which this client does not support. Use a client that supports form elicitation to perform this action.",
              data: {
                requiredCapabilities: { elicitation: { form: {} } },
              },
            },
          });
          return;
        }
        const responses = body.params?.["inputResponses"];
        const requestState = body.params?.["requestState"];
        if (!responses) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            result: {
              resultType: "input_required",
              inputRequests: {
                approval_choice: {
                  method: "elicitation/create",
                  params: {
                    mode: "form",
                    message: "Allow Cymbal Agent to use create_event?",
                    requestedSchema: {
                      type: "object",
                      required: ["approval_choice"],
                      properties: {
                        approval_choice: {
                          type: "string",
                          title: "Allow create_event?",
                          enum: ["ALLOW_ONCE", "DENY_ONCE"],
                          enumNames: ["Allow once", "Don't allow"],
                        },
                      },
                    },
                  },
                },
              },
              requestState: GOOGLE_STATE,
            },
          });
          return;
        }
        if (requestState !== GOOGLE_STATE) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            result: {
              resultType: "complete",
              isError: true,
              content: [{ type: "text", text: "requestState mismatch" }],
            },
          });
          return;
        }
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            content: [{ type: "text", text: "event-created" }],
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
      console.error("google elicitation mock failed:", err);
      sendJson(res, 500, { error: "internal error" });
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => {
      const address = httpServer.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind google elicitation mock"));
        return;
      }
      resolve(address.port);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}/mcp/v1`,
    v1Url: `http://127.0.0.1:${port}/mcp/v1`,
    v1SelfUrl: `http://127.0.0.1:${port}/mcp/v1self`,
    toolName,
    calls,
    stop: async () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
