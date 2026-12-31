import { and, eq } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import { db, servers, tools } from "@jackline/db";
import {
  annotateToolResultWithAccount,
  BadRequestError,
  formatAccountList,
  JacklineError,
  McpMissingCapabilityError,
  NotFoundError,
  resolveUpstreamAccount,
  stripAccountArg,
  UpstreamCredentialFailureError,
  isFirstPartyGoogleApiConnector,
  isInvalidUpstreamTokenError,
  sanitizeUpstreamErrorDetail,
  upstreamHttpStatusFromError,
  type UpstreamAccountRef,
} from "@jackline/shared";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  markSpanError,
  setSpanAttributes,
  SpanKind,
  withSpan,
} from "@jackline/observability";
import type { GatewayConnectionContext } from "../auth/types.js";
import { otelConfig } from "../observability.js";
import type { AllowedMcpTool } from "../policy/listAllowedTools.js";
import {
  assertHttpBinding,
  proxyHttpToolCall,
} from "./proxyHttpToolCall.js";
import {
  callWithAuthRetry,
  type AuthRetrySummary,
  type UpstreamAttemptFailure,
} from "./authRetry.js";
import {
  connectUpstream,
  formatUpstreamError,
  upstreamExpiredCredentialError,
  upstreamHost,
  upstreamTokenRejectedError,
  type UpstreamAuthOptions,
  type UpstreamServerRow,
} from "./upstreamClient.js";
import { callUpstreamTool } from "./upstreamToolResult.js";
import { proxyGoogleApiToolCall } from "../googleApis/proxyGoogleApiToolCall.js";
import {
  listUpstreamAccountsByServer,
  touchUpstreamAccountUsed,
} from "./upstreamAccounts.js";
import { mcpProtocolLogFields } from "./protocolLogFields.js";

async function touchServerHealth(
  serverId: string,
  health: "healthy" | "unhealthy",
): Promise<void> {
  try {
    await db
      .update(servers)
      .set({ health, updatedAt: new Date() })
      .where(eq(servers.id, serverId));
  } catch {
    // best-effort
  }
}

function toolResultErrorText(result: CallToolResult): string {
  const parts = result.content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text.trim())
    .filter(Boolean);
  if (parts.length > 0) return parts.join("\n");
  return "upstream tool returned isError without text content";
}

/**
 * One MCP tools/call attempt. Connect-phase auth failures are already
 * refresh-retried inside {@link connectUpstream}; only a tools/call that the
 * upstream rejects as unauthorized is flagged `authRejected` for one retry.
 */
export type ProxyMrtr = {
  inputResponses?: Record<string, unknown>;
  requestState?: string;
};

async function attemptMcpToolCall(
  ctx: GatewayConnectionContext,
  tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name">,
  server: UpstreamServerRow,
  toolName: string,
  args: Record<string, unknown>,
  forceRefresh: boolean,
  auth?: UpstreamAuthOptions,
  mrtr?: ProxyMrtr,
): Promise<Result<CallToolResult, UpstreamAttemptFailure>> {
  return withSpan(otelConfig, {
    name: "jackline.upstream.mcp.call",
    tracerName: "jackline-gateway",
    kind: SpanKind.CLIENT,
    attributes: {
      "jackline.server.id": server.id,
      "jackline.upstream.kind": "mcp",
      "jackline.upstream.tool_name": toolName,
      "jackline.upstream.force_refresh": forceRefresh,
      ...upstreamHost(server.baseUrl),
    },
    fn: async () => {
      const attempt = await attemptMcpToolCallUntraced(
        ctx,
        tool,
        server,
        toolName,
        args,
        forceRefresh,
        auth,
        mrtr,
      );
      if (attempt.isErr()) {
        setSpanAttributes({
          "jackline.upstream.auth_rejected": attempt.error.authRejected,
        });
        markSpanError(attempt.error.error);
      }
      return attempt;
    },
  });
}

async function attemptMcpToolCallUntraced(
  ctx: GatewayConnectionContext,
  tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name">,
  server: UpstreamServerRow,
  toolName: string,
  args: Record<string, unknown>,
  forceRefresh: boolean,
  auth?: UpstreamAuthOptions,
  mrtr?: ProxyMrtr,
): Promise<Result<CallToolResult, UpstreamAttemptFailure>> {
  const connected = await connectUpstream(
    ctx.log,
    ctx.tenantId,
    ctx.connection.userId,
    server,
    { ...auth, ...(forceRefresh ? { forceRefresh: true } : {}) },
  );
  if (connected.isErr()) {
    await touchServerHealth(server.id, "unhealthy");
    return err({
      error: connected.error,
      authRejected: false,
      upstreamStatus: upstreamHttpStatusFromError(connected.error),
    });
  }

  const usedAuth = connected.value.auth;
  ctx.upstreamProtocolVersion = connected.value.client.protocolVersion;
  ctx.upstreamProtocolEra = connected.value.client.era;
  const protocolFields = mcpProtocolLogFields({
    clientProtocolVersion: ctx.clientProtocolVersion,
    clientProtocolEra: ctx.clientProtocolEra,
    serverId: server.id,
    upstreamProtocolVersion: connected.value.client.protocolVersion,
    upstreamProtocolEra: connected.value.client.era,
  });
  const attemptNo = forceRefresh ? 2 : 1;
  const authRejected = (e: JacklineError) =>
    server.authMethod === "oauth" &&
    !(e instanceof UpstreamCredentialFailureError) &&
    isInvalidUpstreamTokenError(e.message);
  const failure = async (
    e: JacklineError,
    status: number | null,
  ): Promise<UpstreamAttemptFailure> => {
    const rejected = authRejected(e);
    if (rejected) {
      ctx.log.warn(
        {
          serverId: server.id,
          toolId: tool.toolId,
          connectionId: ctx.connection.id,
          attempt: attemptNo,
          forceRefresh,
          upstreamStatus: status,
          secretId: usedAuth?.secretId ?? null,
          upstreamAccountId: usedAuth?.upstreamAccountId ?? null,
          requestedAccountId: auth?.accountId ?? null,
          refreshed: usedAuth?.refreshed ?? null,
          ...protocolFields,
        },
        "proxyToolCall upstream rejected bearer",
      );
      // TEMPORARY (upstream-auth-diagnostics): no-op unless the debug flag is on.
      await connected.value.inspectToken({
        phase: "call",
        attempt: attemptNo,
        connectionId: ctx.connection.id,
      });
    }
    return { error: e, authRejected: rejected, upstreamStatus: status, auth: usedAuth };
  };

  try {
    const result = await callUpstreamTool(
      connected.value.client,
      toolName,
      args,
      mrtr,
    );

    if (
      (result as { resultType?: string }).resultType === "input_required"
    ) {
      await touchServerHealth(server.id, "healthy");
      ctx.log.info(
        {
          toolId: tool.toolId,
          serverId: server.id,
          upstreamName: toolName,
          jacklineName: tool.name,
          ...protocolFields,
        },
        "proxyToolCall input_required",
      );
      return ok(result);
    }

    if (result.isError) {
      await touchServerHealth(server.id, "unhealthy");
      const detail = toolResultErrorText(result);
      ctx.log.warn(
        {
          toolId: tool.toolId,
          serverId: server.id,
          detail: sanitizeUpstreamErrorDetail(detail),
          ...protocolFields,
        },
        "proxyToolCall upstream isError",
      );
      const e = new JacklineError(
        "INTERNAL",
        `Upstream tool returned error: ${detail}`,
      );
      return err(await failure(e, upstreamHttpStatusFromError(detail)));
    }

    await touchServerHealth(server.id, "healthy");
    ctx.log.info(
      {
        toolId: tool.toolId,
        serverId: server.id,
        upstreamName: toolName,
        jacklineName: tool.name,
        ...protocolFields,
      },
      "proxyToolCall ok",
    );
    return ok(result);
  } catch (cause) {
    if (cause instanceof McpMissingCapabilityError) {
      await touchServerHealth(server.id, "healthy");
      ctx.log.warn(
        {
          toolId: tool.toolId,
          serverId: server.id,
          requiredCapabilities: cause.requiredCapabilities ?? null,
          ...protocolFields,
        },
        "proxyToolCall missing client capability",
      );
      return ok({
        content: [{ type: "text", text: cause.message }],
        isError: true,
      });
    }
    await touchServerHealth(server.id, "unhealthy");
    const jacklineErr = formatUpstreamError(cause, "call");
    ctx.log.warn(
      { err: cause, toolId: tool.toolId, serverId: server.id, ...protocolFields },
      "proxyToolCall failed",
    );
    return err(await failure(jacklineErr, upstreamHttpStatusFromError(cause)));
  } finally {
    await connected.value.close();
  }
}

async function proxyMcpToolCall(
  ctx: GatewayConnectionContext,
  tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name">,
  server: UpstreamServerRow,
  toolName: string,
  args: Record<string, unknown>,
  auth?: UpstreamAuthOptions,
  mrtr?: ProxyMrtr,
): Promise<Result<CallToolResult, JacklineError>> {
  return callWithAuthRetry({
    attempt: (forceRefresh) =>
      attemptMcpToolCall(
        ctx,
        tool,
        server,
        toolName,
        args,
        forceRefresh,
        auth,
        mrtr,
      ),
    expiredError: () => upstreamExpiredCredentialError(server),
    rejectedAfterRefresh: (retry) =>
      upstreamTokenRejectedError(server, retry.error),
    onRetry: () =>
      ctx.log.info(
        { serverId: server.id, toolId: tool.toolId },
        "upstream MCP tool auth failed; force-refreshing OAuth and retrying call",
      ),
    onSummary: (summary: AuthRetrySummary) => {
      const fields = {
        serverId: server.id,
        toolId: tool.toolId,
        connectionId: ctx.connection.id,
        requestedAccountId: auth?.accountId ?? null,
        outcome: summary.outcome,
        attempts: summary.attempts,
      };
      if (summary.outcome === "ok") {
        ctx.log.info(fields, "proxyToolCall auth retry succeeded");
      } else if (summary.outcome !== "error" || summary.attempts.length > 1) {
        ctx.log.warn(fields, "proxyToolCall auth retry failed");
      }
    },
  });
}

/**
 * Proxy a Jackline tool invocation to the upstream MCP server or HTTP API.
 */
export async function proxyToolCall(
  ctx: GatewayConnectionContext,
  tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">,
  args: Record<string, unknown>,
  mrtr?: ProxyMrtr,
): Promise<Result<CallToolResult, JacklineError>> {
  const { tenantId } = ctx;

  if (tool.synthetic === "list_accounts") {
    const byServer = await listUpstreamAccountsByServer(tenantId, ctx.connection.userId, [
      tool.serverId,
    ]);
    const accounts = byServer.get(tool.serverId) ?? [];
    return ok({
      content: [
        {
          type: "text",
          text: accounts.length
            ? `Connected accounts: ${formatAccountList(accounts)}.`
            : "No accounts are connected.",
        },
      ],
    });
  }

  const [row] = await db
    .select({
      toolId: tools.id,
      toolName: tools.name,
      toolStatus: tools.status,
      httpMethod: tools.httpMethod,
      pathTemplate: tools.pathTemplate,
      serverId: servers.id,
      baseUrl: servers.baseUrl,
      authMethod: servers.authMethod,
      credentialMode: servers.credentialMode,
      kind: servers.kind,
      serverStatus: servers.status,
      serverName: servers.name,
      connectorKey: servers.connectorKey,
    })
    .from(tools)
    .innerJoin(servers, eq(servers.id, tools.serverId))
    .where(and(eq(tools.id, tool.toolId), eq(tools.tenantId, tenantId)))
    .limit(1);

  if (!row) {
    return err(new NotFoundError(`Tool ${tool.toolId} not found`));
  }

  if (row.toolStatus !== "active") {
    return err(new BadRequestError(`Tool is ${row.toolStatus}`));
  }

  const upstreamServer: UpstreamServerRow = {
    id: row.serverId,
    name: row.serverName,
    baseUrl: row.baseUrl,
    authMethod: row.authMethod,
    credentialMode: row.credentialMode,
    kind: row.kind,
    status: row.serverStatus,
    connectorKey: row.connectorKey,
  };

  const prepared = await prepareAccountCall(
    tenantId,
    ctx.connection.userId,
    upstreamServer,
    args,
  );
  if (prepared.isErr()) return err(prepared.error);

  if (row.kind === "api") {
    if (isFirstPartyGoogleApiConnector(row.connectorKey)) {
      const result = await proxyGoogleApiToolCall(
        ctx,
        upstreamServer,
        {
          toolId: row.toolId,
          toolName: row.toolName,
          connectorKey: row.connectorKey,
        },
        prepared.value.args,
        prepared.value.auth,
      );

      if (result.isErr()) {
        if (!(result.error instanceof BadRequestError)) {
          await touchServerHealth(row.serverId, "unhealthy");
        }
        return err(result.error);
      }

      await touchServerHealth(row.serverId, "healthy");
      return ok(await finishAccountCall(result.value, prepared.value.account));
    }

    const binding = assertHttpBinding(ctx.log, row);
    if (binding.isErr()) return err(binding.error);

    const result = await proxyHttpToolCall(
      ctx,
      upstreamServer,
      {
        toolId: row.toolId,
        toolName: row.toolName,
        httpMethod: binding.value.httpMethod,
        pathTemplate: binding.value.pathTemplate,
      },
      prepared.value.args,
      prepared.value.auth,
    );

    if (result.isErr()) {
      await touchServerHealth(row.serverId, "unhealthy");
      return err(result.error);
    }

    await touchServerHealth(row.serverId, "healthy");
    return ok(await finishAccountCall(result.value, prepared.value.account));
  }

  if (row.kind === "mcp") {
    const proxied = await proxyMcpToolCall(
      ctx,
      tool,
      upstreamServer,
      row.toolName,
      prepared.value.args,
      prepared.value.auth,
      mrtr,
    );
    if (proxied.isErr()) return proxied;
    if ((proxied.value as { resultType?: string }).resultType === "input_required") {
      return proxied;
    }
    return ok(await finishAccountCall(proxied.value, prepared.value.account));
  }

  return err(
    new BadRequestError(`Unsupported server kind "${row.kind as string}"`),
  );
}

async function prepareAccountCall(
  tenantId: string,
  userId: string,
  server: UpstreamServerRow,
  args: Record<string, unknown>,
): Promise<
  Result<
    {
      args: Record<string, unknown>;
      auth: UpstreamAuthOptions | undefined;
      account: UpstreamAccountRef | undefined;
    },
    JacklineError
  >
> {
  const stripped = stripAccountArg(args);
  if (server.authMethod !== "oauth" || server.credentialMode === "shared") {
    return ok({ args: stripped.rest, auth: undefined, account: undefined });
  }
  const byServer = await listUpstreamAccountsByServer(tenantId, userId, [server.id]);
  const accounts = byServer.get(server.id) ?? [];
  if (accounts.length === 0) {
    return ok({ args: stripped.rest, auth: undefined, account: undefined });
  }
  const resolved = resolveUpstreamAccount({
    accounts,
    requested: stripped.requested,
  });
  if (!resolved.ok) return err(new BadRequestError(resolved.message));
  return ok({
    args: stripped.rest,
    auth: { accountId: resolved.account.id, accountSelection: "explicit" },
    account: resolved.account,
  });
}

async function finishAccountCall(
  result: CallToolResult,
  account: UpstreamAccountRef | undefined,
): Promise<CallToolResult> {
  if (!account) return result;
  await touchUpstreamAccountUsed(account.id);
  const annotated = annotateToolResultWithAccount(
    {
      content: result.content.flatMap((item) =>
        item.type === "text" ? [{ type: "text" as const, text: item.text }] : [],
      ),
    },
    account,
  );
  return {
    ...result,
    content: [
      annotated.content[0]!,
      ...result.content,
    ],
    _meta: {
      ...(result._meta ?? {}),
      ...annotated._meta,
    },
  };
}
