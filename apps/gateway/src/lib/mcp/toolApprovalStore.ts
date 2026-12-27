import { and, eq } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import {
  db,
  mcpRequestStateNonces,
  notifications,
  toolApprovals,
  type ToolApproval,
} from "@jackline/db";
import {
  BadRequestError,
  JacklineError,
  NotFoundError,
  SetupError,
} from "@jackline/shared";
import { getSecretBox, secretAad } from "../secretBox.js";

export const TOOL_APPROVAL_TTL_MS = 30 * 60 * 1000;
export const TOOL_APPROVAL_KIND = "mcp_tool_approval";
/**
 * Bound the in-request wait so MCP clients receive the approvalNeeded result
 * before typical request timeouts abort the call. Approvals still last 30 minutes.
 */
export const TOOL_APPROVAL_WAIT_MS = 5_000;

export type ToolApprovalSecretPayload = {
  arguments: Record<string, unknown>;
  upstreamRequestState: string | null;
  accountId: string | null;
};

export async function consumeRequestStateNonce(input: {
  nonce: string;
  tenantId: string;
  expiresAt: Date;
}): Promise<Result<void, JacklineError>> {
  try {
    const [existing] = await db
      .select()
      .from(mcpRequestStateNonces)
      .where(eq(mcpRequestStateNonces.nonce, input.nonce))
      .limit(1);
    if (existing?.consumedAt) {
      return err(new BadRequestError("requestState already used"));
    }
    if (!existing) {
      await db.insert(mcpRequestStateNonces).values({
        nonce: input.nonce,
        tenantId: input.tenantId,
        expiresAt: input.expiresAt,
        consumedAt: new Date(),
      });
      return ok(undefined);
    }
    await db
      .update(mcpRequestStateNonces)
      .set({ consumedAt: new Date() })
      .where(eq(mcpRequestStateNonces.nonce, input.nonce));
    return ok(undefined);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "nonce store failed";
    return err(new SetupError(message));
  }
}

export async function findReusableApproval(input: {
  tenantId: string;
  userId: string;
  connectionId: string;
  toolId: string;
  argsDigest: string;
}): Promise<ToolApproval | null> {
  const rows = await db
    .select()
    .from(toolApprovals)
    .where(
      and(
        eq(toolApprovals.tenantId, input.tenantId),
        eq(toolApprovals.userId, input.userId),
        eq(toolApprovals.connectionId, input.connectionId),
        eq(toolApprovals.toolId, input.toolId),
        eq(toolApprovals.argsDigest, input.argsDigest),
      ),
    );
  const now = Date.now();
  return (
    rows.find(
      (row) =>
        (row.status === "pending" ||
          row.status === "approved" ||
          row.status === "declined") &&
        row.expiresAt.getTime() > now,
    ) ?? null
  );
}

export async function createToolApproval(input: {
  tenantId: string;
  userId: string;
  connectionId: string;
  serverId: string;
  toolId: string;
  jacklineToolName: string;
  upstreamToolName: string;
  argsDigest: string;
  message: string;
  requestedSchema: Record<string, unknown>;
  inputRequestKey: string;
  secret: ToolApprovalSecretPayload;
}): Promise<Result<ToolApproval, JacklineError>> {
  const boxResult = getSecretBox();
  if (boxResult.isErr()) return err(boxResult.error);
  const encrypted = boxResult.value.encrypt(
    new TextEncoder().encode(JSON.stringify(input.secret)),
    secretAad({
      tenantId: input.tenantId,
      kind: TOOL_APPROVAL_KIND,
      serverId: input.serverId,
      userId: input.userId,
      connectionId: input.connectionId,
    }),
  );
  if (encrypted.isErr()) return err(encrypted.error);

  try {
    const [row] = await db
      .insert(toolApprovals)
      .values({
        tenantId: input.tenantId,
        userId: input.userId,
        connectionId: input.connectionId,
        serverId: input.serverId,
        toolId: input.toolId,
        jacklineToolName: input.jacklineToolName,
        upstreamToolName: input.upstreamToolName,
        argsDigest: input.argsDigest,
        message: input.message,
        requestedSchema: input.requestedSchema,
        inputRequestKey: input.inputRequestKey,
        ciphertext: encrypted.value.ciphertext,
        nonce: encrypted.value.nonce,
        keyVersion: encrypted.value.keyVersion,
        expiresAt: new Date(Date.now() + TOOL_APPROVAL_TTL_MS),
      })
      .returning();
    if (!row) return err(new SetupError("Failed to create tool approval"));

    await db.insert(notifications).values({
      tenantId: input.tenantId,
      userId: input.userId,
      type: "tool_approval.pending",
      title: "Approval needed",
      body: input.message.slice(0, 500),
      href: `/tool-approvals?id=${row.id}`,
      meta: { approvalId: row.id, toolName: input.jacklineToolName },
    });
    return ok(row);
  } catch (cause) {
    const message =
      cause instanceof Error ? cause.message : "Failed to create tool approval";
    return err(new SetupError(message));
  }
}

export function decryptToolApproval(
  row: ToolApproval,
): Result<ToolApprovalSecretPayload, JacklineError> {
  const boxResult = getSecretBox();
  if (boxResult.isErr()) return err(boxResult.error);
  const decrypted = boxResult.value.decrypt(
    {
      ciphertext: row.ciphertext,
      nonce: row.nonce,
      keyVersion: row.keyVersion,
    },
    secretAad({
      tenantId: row.tenantId,
      kind: TOOL_APPROVAL_KIND,
      serverId: row.serverId,
      userId: row.userId,
      connectionId: row.connectionId,
    }),
  );
  if (decrypted.isErr()) return err(decrypted.error);
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(decrypted.value),
    ) as ToolApprovalSecretPayload;
    return ok(parsed);
  } catch {
    return err(new SetupError("Failed to read tool approval"));
  }
}

export async function loadToolApproval(
  tenantId: string,
  id: string,
): Promise<ToolApproval | null> {
  const [row] = await db
    .select()
    .from(toolApprovals)
    .where(and(eq(toolApprovals.id, id), eq(toolApprovals.tenantId, tenantId)))
    .limit(1);
  return row ?? null;
}

export async function waitForToolApprovalDecision(
  tenantId: string,
  id: string,
  timeoutMs = TOOL_APPROVAL_WAIT_MS,
): Promise<ToolApproval | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = await loadToolApproval(tenantId, id);
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) {
      await db
        .update(toolApprovals)
        .set({ status: "expired", updatedAt: new Date() })
        .where(
          and(eq(toolApprovals.id, id), eq(toolApprovals.tenantId, tenantId)),
        );
      return { ...row, status: "expired" };
    }
    if (row.status === "approved" || row.status === "declined") return row;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return loadToolApproval(tenantId, id);
}

export async function consumeToolApproval(
  tenantId: string,
  id: string,
): Promise<Result<ToolApproval, JacklineError>> {
  const [row] = await db
    .update(toolApprovals)
    .set({
      status: "consumed",
      consumedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(toolApprovals.id, id),
        eq(toolApprovals.tenantId, tenantId),
        eq(toolApprovals.status, "approved"),
      ),
    )
    .returning();
  if (row) return ok(row);

  const [declined] = await db
    .update(toolApprovals)
    .set({
      status: "consumed",
      consumedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(toolApprovals.id, id),
        eq(toolApprovals.tenantId, tenantId),
        eq(toolApprovals.status, "declined"),
      ),
    )
    .returning();
  if (declined) return ok(declined);
  return err(new NotFoundError("Tool approval is not available"));
}

export function approvalNeededResult(input: {
  approvalId: string;
  webOrigin: string;
  toolName: string;
}): {
  content: Array<{ type: "text"; text: string }>;
  _meta: Record<string, unknown>;
} {
  const url = `${input.webOrigin.replace(/\/$/, "")}/tool-approvals?id=${input.approvalId}`;
  return {
    content: [
      {
        type: "text",
        text: [
          `This action needs your approval before Jackline can run \`${input.toolName}\`.`,
          `Open ${url} to allow or decline it. The approval expires in 30 minutes and can be used once.`,
          `After you decide, retry the tool if the original call already returned.`,
        ].join(" "),
      },
    ],
    _meta: {
      "jackline/toolApproval": {
        id: input.approvalId,
        url,
      },
    },
  };
}
