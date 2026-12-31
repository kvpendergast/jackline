import { err, ok, type Result } from "neverthrow";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  BadRequestError,
  GMAIL_API_CONNECTOR_KEY,
  GOOGLE_CALENDAR_API_CONNECTOR_KEY,
  GOOGLE_DRIVE_API_CONNECTOR_KEY,
  isFirstPartyGoogleApiConnector,
  isInvalidUpstreamTokenError,
  JacklineError,
  UpstreamCredentialFailureError,
  upstreamHttpStatusFromError,
} from "@jackline/shared";
import type { Logger } from "pino";
import type { GatewayConnectionContext } from "../auth/types.js";
import type {
  resolveUpstreamAuthHeaders,
  UpstreamAuthOptions,
  UpstreamServerRow,
} from "../mcp/upstreamClient.js";
import { executeCalendarApiTool } from "./calendarApi.js";
import { executeDriveApiTool } from "./driveApi.js";
import { executeGmailApiTool } from "./gmailApi.js";
import type { GoogleFetch } from "./googleHttp.js";

export type GoogleApiProxyDeps = {
  resolveAuthHeaders?: typeof resolveUpstreamAuthHeaders;
  fetchImpl?: GoogleFetch;
};

async function executeNamedTool(
  connectorKey: string,
  toolName: string,
  args: Record<string, unknown>,
  ctx: {
    log: Logger;
    serverId: string;
    toolId: string;
    baseUrl: string;
    headers: Record<string, string>;
    fetchImpl?: GoogleFetch;
  },
): Promise<Result<CallToolResult, JacklineError>> {
  if (connectorKey === GMAIL_API_CONNECTOR_KEY) {
    return executeGmailApiTool(toolName, args, ctx);
  }
  if (connectorKey === GOOGLE_CALENDAR_API_CONNECTOR_KEY) {
    return executeCalendarApiTool(toolName, args, ctx);
  }
  if (connectorKey === GOOGLE_DRIVE_API_CONNECTOR_KEY) {
    return executeDriveApiTool(toolName, args, ctx);
  }
  return err(new BadRequestError("Not a first-party Google API server"));
}

/**
 * Call a curated Google REST tool using the same OAuth refresh path as other
 * upstream connections. Tokens and message bodies are never logged.
 */
export async function proxyGoogleApiToolCall(
  gw: GatewayConnectionContext,
  server: UpstreamServerRow,
  binding: { toolId: string; toolName: string; connectorKey: string },
  args: Record<string, unknown>,
  auth?: UpstreamAuthOptions,
  deps?: GoogleApiProxyDeps,
): Promise<Result<CallToolResult, JacklineError>> {
  if (!isFirstPartyGoogleApiConnector(binding.connectorKey)) {
    return err(new BadRequestError("Not a first-party Google API server"));
  }

  const { tenantId, connection, log } = gw;
  const upstream = deps?.resolveAuthHeaders
    ? null
    : await import("../mcp/upstreamClient.js");
  const resolveAuth =
    deps?.resolveAuthHeaders ?? upstream!.resolveUpstreamAuthHeaders;

  const headersResult = await resolveAuth(
    log,
    tenantId,
    connection.userId,
    server,
    auth,
  );
  if (headersResult.isErr()) return err(headersResult.error);

  const callCtx = {
    log,
    serverId: server.id,
    toolId: binding.toolId,
    baseUrl: server.baseUrl,
    headers: headersResult.value,
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  };

  const first = await executeNamedTool(
    binding.connectorKey,
    binding.toolName,
    args,
    callCtx,
  );

  let result = first;
  let retriedWithFreshToken = false;
  if (
    first.isErr() &&
    !(first.error instanceof UpstreamCredentialFailureError) &&
    server.authMethod === "oauth" &&
    isInvalidUpstreamTokenError(first.error.message)
  ) {
    log.info(
      { serverId: server.id, toolId: binding.toolId },
      "upstream Google API 401; force-refreshing OAuth and retrying",
    );
    const refreshed = await resolveAuth(log, tenantId, connection.userId, server, {
      ...auth,
      forceRefresh: true,
    });
    if (refreshed.isErr()) return err(refreshed.error);

    if (refreshed.value["Authorization"] !== headersResult.value["Authorization"]) {
      retriedWithFreshToken = true;
      result = await executeNamedTool(
        binding.connectorKey,
        binding.toolName,
        args,
        { ...callCtx, headers: refreshed.value },
      );
    }
  }

  if (result.isErr()) {
    if (
      !(result.error instanceof UpstreamCredentialFailureError) &&
      server.authMethod === "oauth" &&
      isInvalidUpstreamTokenError(result.error.message)
    ) {
      if (retriedWithFreshToken) {
        log.warn(
          {
            serverId: server.id,
            toolId: binding.toolId,
            upstreamStatus: upstreamHttpStatusFromError(result.error),
          },
          "upstream Google API rejected a freshly refreshed token",
        );
        const helpers = upstream ?? (await import("../mcp/upstreamClient.js"));
        return err(helpers.upstreamTokenRejectedError(server, result.error));
      }
      const helpers = upstream ?? (await import("../mcp/upstreamClient.js"));
      return err(helpers.upstreamExpiredCredentialError(server));
    }
    return err(result.error);
  }

  log.info(
    {
      toolId: binding.toolId,
      serverId: server.id,
      toolName: binding.toolName,
    },
    "proxyGoogleApiToolCall ok",
  );

  return ok(result.value);
}
