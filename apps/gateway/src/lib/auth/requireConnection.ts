import type { MiddlewareHandler } from "hono";
import {
  getConfig,
  JACKLINE_AUDIT_REASON_HEADER,
  JacklineError,
  mcpOauthProtectedResourceMetadataUrl,
  publicMcpUrl,
} from "@jackline/shared";
import {
  markSpanError,
  setSpanAttributes,
  withSpan,
} from "@jackline/observability";
import { otelConfig } from "../observability.js";
import { resolveConnectionFromAuthorization } from "./resolveConnection.js";
import type { GatewayEnv } from "./types.js";

function errorStatus(error: JacklineError): number {
  switch (error.code) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "BAD_REQUEST":
      return 400;
    default:
      return 500;
  }
}

function wwwAuthenticateHeader(): string | null {
  const config = getConfig();
  if (config.isErr()) return null;
  const resource = publicMcpUrl(config.value);
  const metadataUrl = mcpOauthProtectedResourceMetadataUrl(resource);
  return `Bearer resource_metadata="${metadataUrl}"`;
}

export const requireConnection: MiddlewareHandler<GatewayEnv> = async (
  c,
  next,
) => {
  const base = c.get("requestContext");
  const requestId = base.requestId;
  const log = base.log;

  const result = await withSpan(otelConfig, {
    name: "jackline.auth.resolve_connection",
    tracerName: "jackline-gateway",
    fn: async () => {
      const resolved = await resolveConnectionFromAuthorization(
        c.req.header("Authorization"),
        log,
      );
      if (resolved.isErr()) {
        // 4xx is a normal auth outcome; only server-side failures are errors.
        if (errorStatus(resolved.error) >= 500) markSpanError(resolved.error);
        else setSpanAttributes({ "jackline.error_code": resolved.error.code });
      }
      return resolved;
    },
  });

  if (result.isErr()) {
    const error = result.error;
    const status = errorStatus(error);
    if (status >= 500) {
      log.error({ err: error }, "gateway auth failed");
    }
    if (status === 401) {
      const www = wwwAuthenticateHeader();
      if (www) c.header("WWW-Authenticate", www);
    }
    return c.json(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      status as 401 | 403 | 400 | 500,
    );
  }

  const { connection, tenantId, secretId } = result.value;
  // Tag the HTTP server span so traces can be filtered per tenant/connection.
  setSpanAttributes({
    "jackline.tenant.id": tenantId,
    "jackline.connection.id": connection.id,
    "jackline.client.id": connection.clientId,
  });
  const rawAuditReason = c.req.header(JACKLINE_AUDIT_REASON_HEADER)?.trim();
  const auditReason =
    rawAuditReason && rawAuditReason.length > 0
      ? rawAuditReason.slice(0, 512)
      : null;
  c.set("gatewayContext", {
    requestId,
    connection,
    tenantId,
    secretId,
    auditReason,
    log: log.child({
      connectionId: connection.id,
      tenantId,
      clientId: connection.clientId,
      userId: connection.userId,
    }),
    clientProtocolVersion: null,
    clientProtocolEra: null,
    upstreamProtocolVersion: null,
    upstreamProtocolEra: null,
  });

  await next();
  return;
};
