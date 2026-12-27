import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { MCP_PROTOCOL_2026_07_28 } from "@jackline/shared";

export type MockVersionedUpstream = {
  baseUrl: string;
  toolName: string;
  protocolVersion: string;
  /** Protocol version returned from initialize, or 2026-07-28 after discover. */
  negotiatedVersion: () => string | null;
  /** protocolVersion the gateway sent on initialize, if any. */
  requestedInitializeVersion: () => string | null;
  methods: () => string[];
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

function headerValue(
  req: IncomingMessage,
  name: string,
): string | undefined {
  const value = req.headers[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * MCP upstream that speaks exactly one protocol revision.
 * Legacy revisions use initialize and negotiate down to that revision.
 * 2026-07-28 rejects initialize and only answers server/discover.
 */
export async function startMockVersionedUpstreamMcp(options: {
  protocolVersion: string;
  toolName?: string;
}): Promise<MockVersionedUpstream> {
  const protocolVersion = options.protocolVersion;
  const toolName = options.toolName ?? "echo";
  const modern = protocolVersion === MCP_PROTOCOL_2026_07_28;
  const seenMethods: string[] = [];
  let negotiated: string | null = null;
  let requestedInitialize: string | null = null;

  const httpServer: Server = createServer(async (req, res) => {
    try {
      if (req.method === "GET" || req.method === "DELETE") {
        // Streamable HTTP clients treat GET 405 as "no SSE stream".
        res.statusCode = 405;
        res.end();
        return;
      }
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
        params?: {
          protocolVersion?: string;
          name?: string;
          arguments?: { message?: string };
          _meta?: Record<string, unknown>;
        };
      };
      const id = body.id ?? null;
      const method = body.method ?? "";
      if (method) seenMethods.push(method);

      if (method === "notifications/initialized") {
        res.statusCode = 202;
        res.end();
        return;
      }

      if (modern) {
        handleModern({ req, res, id, method, body, protocolVersion, toolName });
        if (method === "server/discover") negotiated = protocolVersion;
        return;
      }

      handleLegacy({
        req,
        res,
        id,
        method,
        body,
        protocolVersion,
        toolName,
        onInitialize: (requested) => {
          requestedInitialize = requested;
          negotiated = protocolVersion;
        },
      });
    } catch (err) {
      console.error("versioned mock upstream request failed:", err);
      sendJson(res, 500, { error: "internal error" });
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => {
      const address = httpServer.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind versioned mock upstream"));
        return;
      }
      resolve(address.port);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}/mcp`,
    toolName,
    protocolVersion,
    negotiatedVersion: () => negotiated,
    requestedInitializeVersion: () => requestedInitialize,
    methods: () => [...seenMethods],
    stop: async () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function handleModern(input: {
  req: IncomingMessage;
  res: ServerResponse;
  id: string | number | null;
  method: string;
  body: {
    params?: {
      name?: string;
      arguments?: { message?: string };
    };
  };
  protocolVersion: string;
  toolName: string;
}): void {
  const { req, res, id, method, body, protocolVersion, toolName } = input;

  if (method === "initialize") {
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

  const versionHeader = headerValue(req, "mcp-protocol-version");
  if (versionHeader !== protocolVersion) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32022,
        message: "Unsupported protocol version",
        data: { supported: [protocolVersion], requested: versionHeader ?? null },
      },
    });
    return;
  }

  if (method === "server/discover") {
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        supportedVersions: [protocolVersion],
        capabilities: { tools: {} },
        ttlMs: 0,
        cacheScope: "public",
      },
    });
    return;
  }

  if (method === "tools/list") {
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        tools: [
          {
            name: toolName,
            description: "Version-pinned mock echo tool",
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

  if (method === "tools/call") {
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
}

function handleLegacy(input: {
  req: IncomingMessage;
  res: ServerResponse;
  id: string | number | null;
  method: string;
  body: {
    params?: {
      protocolVersion?: string;
      name?: string;
      arguments?: { message?: string };
    };
  };
  protocolVersion: string;
  toolName: string;
  onInitialize: (requested: string | null) => void;
}): void {
  const { req, res, id, method, body, protocolVersion, toolName, onInitialize } =
    input;

  if (method === "server/discover") {
    sendJson(res, 404, {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not found" },
    });
    return;
  }

  if (method === "initialize") {
    const requested =
      typeof body.params?.protocolVersion === "string"
        ? body.params.protocolVersion
        : null;
    onInitialize(requested);
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "versioned-mock-upstream", version: "0.0.0" },
      },
    });
    return;
  }

  const versionHeader = headerValue(req, "mcp-protocol-version");
  if (versionHeader != null && versionHeader !== protocolVersion) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32022,
        message: "Unsupported protocol version",
        data: { supported: [protocolVersion], requested: versionHeader },
      },
    });
    return;
  }

  if (method === "tools/list") {
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: toolName,
            description: "Version-pinned mock echo tool",
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
            },
          },
        ],
      },
    });
    return;
  }

  if (method === "tools/call") {
    const message = body.params?.arguments?.message;
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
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
}
