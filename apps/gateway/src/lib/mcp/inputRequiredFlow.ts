import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  CallToolResult,
  ElicitRequestFormParams,
} from "@modelcontextprotocol/sdk/types.js";
import { err, ok, type Result } from "neverthrow";
import {
  BadRequestError,
  firstFormElicitation,
  getConfig,
  isInputRequiredResult,
  JacklineError,
  readInputRequests,
} from "@jackline/shared";
import type { GatewayConnectionContext } from "../auth/types.js";
import type { AllowedMcpTool } from "../policy/listAllowedTools.js";
import { argsDigest } from "./canonicalJson.js";
import {
  downstreamSupportsFormElicitation,
  getMcpCallContext,
  type McpCallContext,
} from "./mcpCallContext.js";
import { proxyToolCall, type ProxyMrtr } from "./proxyToolCall.js";
import {
  REQUEST_STATE_TTL_MS,
  sealRequestState,
  unsealRequestState,
} from "./requestStateSeal.js";
import { getSecretBox } from "../secretBox.js";
import {
  approvalNeededResult,
  consumeRequestStateNonce,
  consumeToolApproval,
  createToolApproval,
  decryptToolApproval,
  findReusableApproval,
  waitForToolApprovalDecision,
} from "./toolApprovalStore.js";

function webOrigin(): string {
  const config = getConfig();
  return config.isOk() ? config.value.WEB_ORIGIN : "http://127.0.0.1:5173";
}

function resultField(result: CallToolResult, key: string): unknown {
  return (result as CallToolResult & Record<string, unknown>)[key];
}

export async function executeGatewayToolCall(input: {
  ctx: GatewayConnectionContext;
  tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">;
  args: Record<string, unknown>;
  server?: McpServer;
  relatedRequestId?: string | number;
}): Promise<Result<CallToolResult, JacklineError>> {
  const callContext = getMcpCallContext(input.ctx.connection.id);
  const digest = argsDigest(input.args);

  if (callContext?.era === "modern" && callContext.requestState) {
    return retryModernCall(input, digest, callContext.requestState, callContext.inputResponses);
  }

  if (callContext?.era !== "modern") {
    const reused = await resumeLegacyApproval(input, digest);
    if (reused) return reused;
  }

  const proxied = await proxyToolCall(input.ctx, input.tool, input.args);
  if (proxied.isErr()) return proxied;
  if (!isInputRequiredResult(proxied.value)) return proxied;

  if (callContext?.era === "modern") {
    return ok(await sealModernInputRequired(input, digest, proxied.value));
  }

  return handleLegacyInputRequired(input, digest, proxied.value, callContext);
}

async function retryModernCall(
  input: {
    ctx: GatewayConnectionContext;
    tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">;
    args: Record<string, unknown>;
  },
  digest: string,
  sealed: string,
  inputResponses: Record<string, unknown> | undefined,
): Promise<Result<CallToolResult, JacklineError>> {
  const box = getSecretBox();
  if (box.isErr()) return err(box.error);
  const opened = unsealRequestState(box.value, sealed, {
    tenantId: input.ctx.tenantId,
    userId: input.ctx.connection.userId,
    connectionId: input.ctx.connection.id,
  });
  if (opened.isErr()) return err(opened.error);
  const payload = opened.value;
  if (
    payload.toolId !== input.tool.toolId ||
    payload.toolName !== input.tool.name ||
    payload.serverId !== input.tool.serverId ||
    payload.argsDigest !== digest
  ) {
    return err(new BadRequestError("requestState does not match this tool call"));
  }
  const consumed = await consumeRequestStateNonce({
    nonce: payload.nonce,
    tenantId: input.ctx.tenantId,
    expiresAt: new Date(payload.exp),
  });
  if (consumed.isErr()) return err(consumed.error);

  const mrtr: ProxyMrtr = {};
  if (inputResponses) mrtr.inputResponses = inputResponses;
  if (payload.upstreamRequestState) {
    mrtr.requestState = payload.upstreamRequestState;
  }
  const proxied = await proxyToolCall(input.ctx, input.tool, input.args, mrtr);
  if (proxied.isErr()) return proxied;
  if (isInputRequiredResult(proxied.value)) {
    return ok(await sealModernInputRequired(input, digest, proxied.value));
  }
  return proxied;
}

async function sealModernInputRequired(
  input: {
    ctx: GatewayConnectionContext;
    tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">;
  },
  digest: string,
  result: CallToolResult,
): Promise<CallToolResult> {
  const box = getSecretBox();
  if (box.isErr()) throw box.error;
  const upstreamState =
    typeof resultField(result, "requestState") === "string"
      ? (resultField(result, "requestState") as string)
      : null;
  const sealed = sealRequestState(box.value, {
    tenantId: input.ctx.tenantId,
    userId: input.ctx.connection.userId,
    connectionId: input.ctx.connection.id,
    serverId: input.tool.serverId,
    toolId: input.tool.toolId,
    toolName: input.tool.name,
    argsDigest: digest,
    accountId: null,
    upstreamRequestState: upstreamState,
    exp: Date.now() + REQUEST_STATE_TTL_MS,
  });
  if (sealed.isErr()) throw sealed.error;
  return {
    ...result,
    resultType: "input_required",
    requestState: sealed.value,
    content: Array.isArray(result.content) ? result.content : [],
  } as CallToolResult;
}

async function resumeLegacyApproval(
  input: {
    ctx: GatewayConnectionContext;
    tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">;
    args: Record<string, unknown>;
  },
  digest: string,
): Promise<Result<CallToolResult, JacklineError> | null> {
  const existing = await findReusableApproval({
    tenantId: input.ctx.tenantId,
    userId: input.ctx.connection.userId,
    connectionId: input.ctx.connection.id,
    toolId: input.tool.toolId,
    argsDigest: digest,
  });
  if (!existing) return null;
  if (existing.status === "pending") {
    const decided = await waitForToolApprovalDecision(
      input.ctx.tenantId,
      existing.id,
    );
    if (!decided || decided.status === "pending") {
      return ok(approvalNeededResult({
        approvalId: existing.id,
        webOrigin: webOrigin(),
        toolName: input.tool.name,
      }));
    }
    return completeApproval(input, decided.id);
  }
  if (existing.status === "approved" || existing.status === "declined") {
    return completeApproval(input, existing.id);
  }
  return null;
}

async function handleLegacyInputRequired(
  input: {
    ctx: GatewayConnectionContext;
    tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">;
    args: Record<string, unknown>;
    server?: McpServer;
    relatedRequestId?: string | number;
  },
  digest: string,
  result: CallToolResult,
  callContext: McpCallContext | undefined,
): Promise<Result<CallToolResult, JacklineError>> {
  const requests = readInputRequests(resultField(result, "inputRequests"));
  const form = firstFormElicitation(requests);
  const upstreamState =
    typeof resultField(result, "requestState") === "string"
      ? (resultField(result, "requestState") as string)
      : undefined;

  const canRelay =
    Boolean(form) &&
    Boolean(input.server) &&
    downstreamSupportsFormElicitation(callContext);

  if (canRelay && form && input.server) {
    input.ctx.log.info(
      {
        connectionId: input.ctx.connection.id,
        toolId: input.tool.toolId,
        branch: "relay",
        reason: "client declared elicitation.form",
      },
      "legacy input_required",
    );
    try {
      const elicited = await input.server.server.elicitInput(
        {
          mode: "form",
          message: form.message,
          requestedSchema:
            form.requestedSchema as ElicitRequestFormParams["requestedSchema"],
        },
        input.relatedRequestId != null
          ? { relatedRequestId: input.relatedRequestId }
          : undefined,
      );
      const inputResponses = {
        [form.key]:
          elicited.action === "accept"
            ? { action: "accept", content: elicited.content ?? {} }
            : { action: elicited.action },
      };
      const mrtr: ProxyMrtr = { inputResponses };
      if (upstreamState) mrtr.requestState = upstreamState;
      return proxyToolCall(input.ctx, input.tool, input.args, mrtr);
    } catch (cause) {
      input.ctx.log.warn(
        { err: cause, toolId: input.tool.toolId },
        "legacy elicitation relay failed; falling back to Jackline approval",
      );
      input.ctx.log.info(
        {
          connectionId: input.ctx.connection.id,
          toolId: input.tool.toolId,
          branch: "approval_fallback",
          reason: "relay failed",
        },
        "legacy input_required",
      );
    }
  }

  if (!form) {
    input.ctx.log.info(
      {
        connectionId: input.ctx.connection.id,
        toolId: input.tool.toolId,
        branch: "error",
        reason: "upstream input_required has no form elicitation",
      },
      "legacy input_required",
    );
    return err(
      new BadRequestError(
        "Upstream MCP server requires additional input that this client cannot provide",
      ),
    );
  }

  if (!canRelay) {
    const reason = !callContext?.legacyCapabilitiesFound
      ? "no stored capabilities"
      : "client lacks elicitation.form";
    input.ctx.log.info(
      {
        connectionId: input.ctx.connection.id,
        toolId: input.tool.toolId,
        branch: "approval_fallback",
        reason,
      },
      "legacy input_required",
    );
  }

  const created = await createToolApproval({
    tenantId: input.ctx.tenantId,
    userId: input.ctx.connection.userId,
    connectionId: input.ctx.connection.id,
    serverId: input.tool.serverId,
    toolId: input.tool.toolId,
    jacklineToolName: input.tool.name,
    upstreamToolName: input.tool.name,
    argsDigest: digest,
    message: form.message,
    requestedSchema: form.requestedSchema,
    inputRequestKey: form.key,
    secret: {
      arguments: input.args,
      upstreamRequestState: upstreamState ?? null,
      accountId: null,
    },
  });
  if (created.isErr()) return err(created.error);

  input.ctx.log.info(
    {
      approvalId: created.value.id,
      toolId: input.tool.toolId,
      serverId: input.tool.serverId,
    },
    "tool approval pending",
  );

  const decided = await waitForToolApprovalDecision(
    input.ctx.tenantId,
    created.value.id,
  );
  if (!decided || decided.status === "pending" || decided.status === "expired") {
    return ok(
      approvalNeededResult({
        approvalId: created.value.id,
        webOrigin: webOrigin(),
        toolName: input.tool.name,
      }),
    );
  }
  return completeApproval(input, decided.id);
}

async function completeApproval(
  input: {
    ctx: GatewayConnectionContext;
    tool: Pick<AllowedMcpTool, "toolId" | "serverId" | "name" | "synthetic">;
    args: Record<string, unknown>;
  },
  approvalId: string,
): Promise<Result<CallToolResult, JacklineError>> {
  const consumed = await consumeToolApproval(input.ctx.tenantId, approvalId);
  if (consumed.isErr()) return err(consumed.error);
  const row = consumed.value;
  if (row.userId !== input.ctx.connection.userId) {
    return err(new BadRequestError("Approval does not belong to this user"));
  }
  const secret = decryptToolApproval(row);
  if (secret.isErr()) return err(secret.error);

  const decision = row.decision ?? {};
  const action = decision["action"];
  const inputResponses: Record<string, unknown> = {
    [row.inputRequestKey]:
      action === "accept"
        ? { action: "accept", content: decision["content"] ?? {} }
        : { action: action === "decline" ? "decline" : "cancel" },
  };
  const mrtr: ProxyMrtr = { inputResponses };
  if (secret.value.upstreamRequestState) {
    mrtr.requestState = secret.value.upstreamRequestState;
  }
  return proxyToolCall(input.ctx, input.tool, secret.value.arguments, mrtr);
}
