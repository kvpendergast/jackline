import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { db } from "@jackline/db";
import {
  clientIpFromHeaders,
  enforceQuota,
} from "@jackline/quotas";
import {
  ErrorCode,
  getConfig,
  classifyDownstreamMcpProtocol,
  handleDualEraMcpHttp,
  JacklineError,
  mcpOauthIssuerUrl,
  publicApiBaseUrl,
  publicMcpUrl,
  RateLimitedError,
  readJsonBody,
} from "@jackline/shared";
import {
  recordSpanException,
  setSpanAttributes,
} from "@jackline/observability";
import { writeAuditEvent } from "./lib/audit/writeAuditEvent.js";
import { requireConnection } from "./lib/auth/requireConnection.js";
import type { GatewayEnv } from "./lib/auth/types.js";
import { createJacklineMcpServer } from "./lib/mcp/createJacklineMcpServer.js";
import { mcpProtocolLogFields } from "./lib/mcp/protocolLogFields.js";
import { recordConnectionClientProtocol } from "./lib/mcp/protocolObservability.js";
import { requestMiddleware } from "./lib/observability.js";
import { getQuotaLimiter } from "./lib/quotas.js";

export const app = new Hono<GatewayEnv>();

app.onError((err, c) => {
  if (err instanceof RateLimitedError) {
    c.header("Retry-After", String(err.retryAfterSeconds));
    return c.json(
      { error: { code: err.code, message: err.message } },
      429,
    );
  }
  if (err instanceof JacklineError) {
    const status =
      err.code === ErrorCode.UNAUTHORIZED
        ? 401
        : err.code === ErrorCode.FORBIDDEN
          ? 403
          : err.code === ErrorCode.NOT_FOUND
            ? 404
            : err.code === ErrorCode.BAD_REQUEST
              ? 400
              : 500;
    if (status >= 500) recordSpanException(err);
    return c.json({ error: { code: err.code, message: err.message } }, status);
  }
  recordSpanException(err);
  return c.json(
    { error: { code: ErrorCode.INTERNAL, message: "Internal error" } },
    500,
  );
});

app.use(
  "*",
  requestMiddleware as unknown as MiddlewareHandler<
    GatewayEnv,
    "*",
    {},
    Response
  >,
);

app.get("/health", async (c) => {
  try {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, db: true });
  } catch {
    return c.json({ ok: false, db: false }, 503);
  }
});

function protectedResourceMetadata() {
  const config = getConfig();
  if (config.isErr()) throw config.error;
  const resource = publicMcpUrl(config.value);
  const authorizationServer = mcpOauthIssuerUrl(publicApiBaseUrl(config.value));
  return {
    resource,
    authorization_servers: [authorizationServer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp"],
  };
}

/** RFC 9728 OAuth Protected Resource Metadata (root). */
app.get("/.well-known/oauth-protected-resource", (c) => {
  return c.json(protectedResourceMetadata(), 200);
});

/** Path-aware variant when resource is …/mcp. */
app.get("/.well-known/oauth-protected-resource/mcp", (c) => {
  return c.json(protectedResourceMetadata(), 200);
});

app.use("/mcp", requireConnection);
app.use("/mcp", async (c, next) => {
  const gatewayContext = c.get("gatewayContext");
  const started = Date.now();
  try {
    await enforceQuota(c, getQuotaLimiter(), "gateway.mcp", [
      `tenant:${gatewayContext.tenantId}`,
      `connection:${gatewayContext.connection.id}`,
      `ip:${clientIpFromHeaders((name) => c.req.header(name))}`,
    ]);
  } catch (cause) {
    if (cause instanceof RateLimitedError) {
      setSpanAttributes({
        "jackline.quota.bucket": "gateway.mcp",
        "jackline.tool.outcome": "deny",
        "jackline.error_code": cause.code,
      });
      // Best-effort (never throws) so the 429 still goes out if the DB is slow
      // or down; gives admins a trail of throttled connections.
      await writeAuditEvent(gatewayContext.log, {
        tenantId: gatewayContext.tenantId,
        connectionId: gatewayContext.connection.id,
        clientId: gatewayContext.connection.clientId,
        userId: gatewayContext.connection.userId,
        toolId: null,
        toolName: "gateway.mcp",
        serverId: null,
        outcome: "deny",
        reason: ErrorCode.RATE_LIMITED,
        requestId: gatewayContext.requestId,
        latencyMs: Date.now() - started,
        details: {
          code: cause.code,
          retryAfterSeconds: cause.retryAfterSeconds,
        },
      });
    }
    throw cause;
  }
  await next();
});

app.all("/mcp", async (c) => {
  const gatewayContext = c.get("gatewayContext");
  const inbound = c.req.raw;
  let body: unknown = null;
  if (inbound.method === "POST") {
    const parsed = await readJsonBody(inbound.clone());
    if (parsed.ok) body = parsed.body;
  }
  const downstream = classifyDownstreamMcpProtocol(inbound.headers, body);
  gatewayContext.clientProtocolVersion = downstream.protocolVersion;
  gatewayContext.clientProtocolEra = downstream.era;
  const protocolFields = mcpProtocolLogFields({
    clientProtocolVersion: downstream.protocolVersion,
    clientProtocolEra: downstream.era,
  });
  gatewayContext.log = gatewayContext.log.child(protocolFields);
  const requestContext = c.get("requestContext");
  c.set("requestContext", {
    ...requestContext,
    log: requestContext.log.child(protocolFields),
  });
  c.set("gatewayContext", gatewayContext);
  setSpanAttributes({
    "jackline.mcp.client_protocol_version": downstream.protocolVersion ?? "",
    "jackline.mcp.client_protocol_era": downstream.era,
  });
  gatewayContext.log.info(protocolFields, "mcp request");
  await recordConnectionClientProtocol(
    gatewayContext.log,
    gatewayContext.tenantId,
    gatewayContext.connection.id,
    downstream.protocolVersion,
    downstream.era,
  );
  return handleDualEraMcpHttp({
    request: inbound,
    serverInfo: { name: "jackline", version: "0.0.0" },
    capabilities: { tools: {} },
    cacheScope: "private",
    handleLegacy: async (request) => {
      const serverResult = await createJacklineMcpServer(gatewayContext);
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });

      if (serverResult.isErr()) {
        throw serverResult.error;
      }

      const server = serverResult.value;

      await server.connect(transport);
      try {
        return await transport.handleRequest(request);
      } finally {
        await server.close().catch(() => undefined);
      }
    },
  });
});
