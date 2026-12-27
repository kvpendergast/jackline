import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { err, ok, type Result } from "neverthrow";
import {
  markSpanError,
  setSpanAttributes,
  withSpan,
} from "@jackline/observability";
import {
  UpstreamCredentialFailureError,
  type AuditOutcome,
  type JacklineError,
} from "@jackline/shared";
import { writeAuditEvent } from "../audit/writeAuditEvent.js";
import type { GatewayConnectionContext } from "../auth/types.js";
import { otelConfig } from "../observability.js";
import {
  advertisedAllowedTool,
  listAllowedMcpTools,
} from "../policy/listAllowedTools.js";
import { advertiseMcpTools } from "./advertiseMcpTools.js";
import { executeGatewayToolCall } from "./inputRequiredFlow.js";
import { throwUpstreamUrlElicitation } from "./upstreamClient.js";

function outcomeFromProxyError(error: JacklineError): AuditOutcome {
  if (error.code === "BAD_REQUEST" || error.code === "FORBIDDEN") {
    return "deny";
  }
  return "allow_upstream_error";
}

/** Span-level outcome for `jackline.tool.outcome`. */
function spanOutcome(outcome: AuditOutcome): "success" | "deny" | "error" {
  if (outcome === "allow") return "success";
  if (outcome === "deny") return "deny";
  return "error";
}

export async function createJacklineMcpServer(
  ctx: GatewayConnectionContext,
): Promise<Result<McpServer, JacklineError>> {
  const server = new McpServer({ name: "jackline", version: "0.0.0" });

  // Policy evaluation: which tools this connection may see and call.
  const result = await withSpan(otelConfig, {
    name: "jackline.policy.list_allowed_tools",
    tracerName: "jackline-gateway",
    attributes: {
      "jackline.tenant.id": ctx.tenantId,
      "jackline.connection.id": ctx.connection.id,
    },
    fn: async () => {
      const listed = await listAllowedMcpTools(
        ctx.log,
        ctx.tenantId,
        ctx.connection.id,
        ctx.connection.userId,
      );
      if (listed.isErr()) {
        markSpanError(listed.error);
      } else {
        setSpanAttributes({ "jackline.policy.allowed_tool_count": listed.value.length });
      }
      return listed;
    },
  });
  if (result.isErr()) {
    return err(result.error);
  }

  for (const tool of result.value) {
    server.registerTool(
      tool.name,
      {
        title: tool.title ?? tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      },
      async (args, extra) =>
        withSpan(otelConfig, {
          name: "jackline.tool.call",
          tracerName: "jackline-gateway",
          // IDs and names only: never tool arguments or results.
          attributes: {
            "jackline.tool.name": tool.name,
            ...(tool.synthetic ? {} : { "jackline.tool.id": tool.toolId }),
            "jackline.server.id": tool.serverId,
            "jackline.tenant.id": ctx.tenantId,
            "jackline.connection.id": ctx.connection.id,
            "jackline.client.id": ctx.connection.clientId,
            "jackline.mcp.client_protocol_version":
              ctx.clientProtocolVersion ?? "",
            "jackline.mcp.client_protocol_era": ctx.clientProtocolEra ?? "",
          },
          fn: async () => {
            const started = Date.now();
            const requestArgs = args as Record<string, unknown>;
            const proxied = await executeGatewayToolCall({
              ctx,
              tool,
              args: requestArgs,
              server,
              relatedRequestId: extra.requestId,
            });
            const latencyMs = Date.now() - started;

            if (proxied.isErr()) {
              const auditOutcome = outcomeFromProxyError(proxied.error);
              setSpanAttributes({
                "jackline.tool.outcome": spanOutcome(auditOutcome),
              });
              markSpanError(proxied.error);

              await writeAuditEvent(ctx.log, {
                tenantId: ctx.tenantId,
                connectionId: ctx.connection.id,
                clientId: ctx.connection.clientId,
                userId: ctx.connection.userId,
                toolId: tool.synthetic ? null : tool.toolId,
                toolName: tool.name,
                serverId: tool.serverId,
                outcome: auditOutcome,
                reason: ctx.auditReason
                  ? `${ctx.auditReason}; ${proxied.error.message}`
                  : proxied.error.message,
                requestId: ctx.requestId,
                latencyMs,
                toolArgs: requestArgs,
                clientProtocolVersion: ctx.clientProtocolVersion,
                clientProtocolEra: ctx.clientProtocolEra,
                upstreamProtocolVersion: ctx.upstreamProtocolVersion,
                upstreamProtocolEra: ctx.upstreamProtocolEra,
                details: {
                  isError: true,
                  message: proxied.error.message,
                  code: proxied.error.code,
                  ...(proxied.error instanceof UpstreamCredentialFailureError
                    ? {
                        upstreamCredentialKind: proxied.error.kind,
                        reconnectUrl: proxied.error.reconnectUrl,
                      }
                    : {}),
                },
              });

              // Personal upstream OAuth missing/revoked → URL elicitation so
              // Cursor / other harnesses can open My Access and retry.
              if (
                proxied.error instanceof UpstreamCredentialFailureError &&
                proxied.error.requiresUrlElicitation
              ) {
                throwUpstreamUrlElicitation(proxied.error);
              }

              return {
                content: [{ type: "text", text: proxied.error.message }],
                isError: true,
              };
            }

            setSpanAttributes({ "jackline.tool.outcome": "success" });

            await writeAuditEvent(ctx.log, {
              tenantId: ctx.tenantId,
              connectionId: ctx.connection.id,
              clientId: ctx.connection.clientId,
              userId: ctx.connection.userId,
              toolId: tool.synthetic ? null : tool.toolId,
              toolName: tool.name,
              serverId: tool.serverId,
              outcome: "allow",
              reason:
                (proxied.value as { resultType?: string }).resultType ===
                "input_required"
                  ? ctx.auditReason
                    ? `${ctx.auditReason}; input_required`
                    : "input_required"
                  : ctx.auditReason,
              requestId: ctx.requestId,
              latencyMs,
              toolArgs: requestArgs,
              toolResult: proxied.value,
              clientProtocolVersion: ctx.clientProtocolVersion,
              clientProtocolEra: ctx.clientProtocolEra,
              upstreamProtocolVersion: ctx.upstreamProtocolVersion,
              upstreamProtocolEra: ctx.upstreamProtocolEra,
            });

            return proxied.value;
          },
        }),
    );
  }

  if (result.value.length > 0) {
    advertiseMcpTools(
      server,
      result.value.map((tool) => advertisedAllowedTool(tool)),
    );
  }

  return ok(server);
}
