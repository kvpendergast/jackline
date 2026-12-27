import { and, desc, eq } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import { db, toolApprovals, type ToolApproval as ToolApprovalRow } from "@jackline/db";
import {
  BadRequestError,
  ForbiddenError,
  JacklineError,
  NotFoundError,
  SetupError,
  type DecideToolApprovalBody,
  type PublicToolApproval,
} from "@jackline/shared";

function toPublic(row: ToolApprovalRow): PublicToolApproval {
  return {
    id: row.id,
    status: row.status,
    serverId: row.serverId,
    toolId: row.toolId,
    toolName: row.jacklineToolName,
    message: row.message,
    requestedSchema: row.requestedSchema,
    expiresAt: row.expiresAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    tenantId: row.tenantId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function list(
  log: Logger,
  tenantId: string,
  userId: string,
): Promise<Result<{ items: PublicToolApproval[] }, JacklineError>> {
  try {
    const rows = await db
      .select()
      .from(toolApprovals)
      .where(
        and(eq(toolApprovals.tenantId, tenantId), eq(toolApprovals.userId, userId)),
      )
      .orderBy(desc(toolApprovals.createdAt));
    log.debug({ tenantId, userId, count: rows.length }, "toolApprovals.list");
    return ok({ items: rows.map(toPublic) });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "list failed";
    return err(new SetupError(message));
  }
}

async function get(
  log: Logger,
  tenantId: string,
  userId: string,
  id: string,
): Promise<Result<PublicToolApproval, JacklineError>> {
  try {
    const [row] = await db
      .select()
      .from(toolApprovals)
      .where(and(eq(toolApprovals.id, id), eq(toolApprovals.tenantId, tenantId)))
      .limit(1);
    if (!row) return err(new NotFoundError("Tool approval not found"));
    if (row.userId !== userId) {
      return err(new ForbiddenError("Tool approval belongs to another user"));
    }
    log.debug({ tenantId, userId, approvalId: id }, "toolApprovals.get");
    return ok(toPublic(row));
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "get failed";
    return err(new SetupError(message));
  }
}

async function decide(
  log: Logger,
  tenantId: string,
  userId: string,
  id: string,
  body: DecideToolApprovalBody,
): Promise<Result<PublicToolApproval, JacklineError>> {
  try {
    const [row] = await db
      .select()
      .from(toolApprovals)
      .where(and(eq(toolApprovals.id, id), eq(toolApprovals.tenantId, tenantId)))
      .limit(1);
    if (!row) return err(new NotFoundError("Tool approval not found"));
    if (row.userId !== userId) {
      return err(new ForbiddenError("Tool approval belongs to another user"));
    }
    if (row.status !== "pending") {
      return err(new BadRequestError(`Tool approval is ${row.status}`));
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      await db
        .update(toolApprovals)
        .set({ status: "expired", updatedAt: new Date() })
        .where(and(eq(toolApprovals.id, id), eq(toolApprovals.tenantId, tenantId)));
      return err(new BadRequestError("Tool approval expired"));
    }
    if (body.action === "accept" && body.content == null) {
      return err(new BadRequestError("Accepting an approval requires content"));
    }

    const [updated] = await db
      .update(toolApprovals)
      .set({
        status: body.action === "accept" ? "approved" : "declined",
        decision:
          body.action === "accept"
            ? { action: "accept", content: body.content ?? {} }
            : { action: "decline" },
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(toolApprovals.id, id),
          eq(toolApprovals.tenantId, tenantId),
          eq(toolApprovals.userId, userId),
          eq(toolApprovals.status, "pending"),
        ),
      )
      .returning();
    if (!updated) {
      return err(new BadRequestError("Tool approval is no longer pending"));
    }
    log.info(
      { tenantId, userId, approvalId: id, action: body.action },
      "toolApprovals.decide",
    );
    return ok(toPublic(updated));
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "decide failed";
    return err(new SetupError(message));
  }
}

export const toolApprovalServices = {
  list,
  get,
  decide,
};
