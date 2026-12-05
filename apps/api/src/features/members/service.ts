import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import { authorize, canAssignRole, parseOrgRole } from "@jackline/authz";
import {
  auditEvents,
  clients,
  connections,
  db,
  memberships,
  oauthAccessTokens,
  secrets,
  session,
} from "@jackline/db";
import {
  BadRequestError,
  ForbiddenError,
  GATEWAY_TOKEN_KIND,
  NotFoundError,
  SetupError,
  type JacklineError,
  type MembershipRole,
} from "@jackline/shared";
import { toActor } from "../../lib/authz/actor.js";
import type { ActorAuthz } from "../../lib/authz/teamScope.js";

type Ctx = { tenantId: string; requestId: string; actor: ActorAuthz };
type MembershipRow = typeof memberships.$inferSelect;

export type PublicMember = {
  membershipId: string;
  userId: string;
  role: MembershipRole;
  team: string | null;
};

export type RemovedMember = {
  membershipId: string;
  userId: string;
  connectionsDisabled: number;
  gatewayTokensRevoked: number;
  oauthTokensRevoked: number;
  sessionsEnded: boolean;
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function toPublic(row: MembershipRow): PublicMember {
  return {
    membershipId: row.id,
    userId: row.userId,
    role: row.role as MembershipRole,
    team: row.team,
  };
}

/**
 * Loads the target and applies object-level authorization: team admins only
 * see members of their team (others are 404, same as a missing id).
 */
async function loadTarget(
  tx: Tx,
  ctx: Ctx,
  membershipId: string,
  permission: "members:update_role" | "members:remove",
): Promise<Result<MembershipRow, JacklineError>> {
  const [row] = await tx
    .select()
    .from(memberships)
    .where(
      and(eq(memberships.id, membershipId), eq(memberships.tenantId, ctx.tenantId)),
    )
    .limit(1)
    .for("update");
  if (!row) return err(new NotFoundError("Membership not found"));

  const allowed = authorize(toActor(ctx.actor, ctx.tenantId), permission, {
    tenantId: ctx.tenantId,
    ownerUserId: row.userId,
    team: row.team,
  });
  if (allowed.isErr()) return err(allowed.error);

  // Service-client users are managed through their OAuth client.
  const [svc] = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.tenantId, ctx.tenantId), eq(clients.serviceUserId, row.userId)))
    .limit(1);
  if (svc) {
    return err(
      new BadRequestError("Service client users are managed on the client, not here"),
    );
  }
  return ok(row);
}

/** Other owners remaining once `excludeMembershipId` is gone. Locks the owner rows. */
async function otherOwnerCount(
  tx: Tx,
  tenantId: string,
  excludeMembershipId: string,
): Promise<number> {
  const rows = await tx
    .select({ id: memberships.id, role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), ne(memberships.id, excludeMembershipId)))
    .for("update");
  return rows.filter((r) => parseOrgRole(r.role) === "owner").length;
}

async function writeAudit(
  tx: Tx,
  ctx: Ctx,
  action: "members.update_role" | "members.remove",
  target: MembershipRow,
  detail: string,
): Promise<void> {
  // Control-plane events share the audit table until the dedicated activity
  // log lands (rollout step 6). The subject is the affected member; ids only.
  await tx.insert(auditEvents).values({
    tenantId: ctx.tenantId,
    userId: target.userId,
    toolName: action,
    outcome: "allow",
    reason: `by ${ctx.actor.userId}: ${detail}`,
    requestId: ctx.requestId,
    latencyMs: 0,
  });
}

async function updateRole(
  log: Logger,
  ctx: Ctx,
  membershipId: string,
  input: { role: MembershipRole; team?: string | null | undefined },
): Promise<Result<PublicMember, JacklineError>> {
  return db.transaction(async (tx) => {
    const target = await loadTarget(tx, ctx, membershipId, "members:update_role");
    if (target.isErr()) return err(target.error);
    const row = target.value;

    if (row.userId === ctx.actor.userId) {
      return err(new BadRequestError("You cannot change your own role"));
    }

    const current = parseOrgRole(row.role);
    const next = parseOrgRole(input.role);
    if (!current || !next) return err(new BadRequestError("Unknown role"));

    const nextTeam =
      next === "owner" || next === "admin"
        ? null
        : input.team !== undefined
          ? input.team
          : row.team;
    if (next === "team_admin" && !nextTeam) {
      return err(new BadRequestError("Team admins require a team"));
    }

    // Both the role being replaced and the role being granted must be within
    // the actor's reach, and team admins stay inside their own team.
    const mayTouch = canAssignRole(toActor(ctx.actor, ctx.tenantId), current, row.team);
    if (mayTouch.isErr()) return err(mayTouch.error);
    const mayGrant = canAssignRole(toActor(ctx.actor, ctx.tenantId), next, nextTeam);
    if (mayGrant.isErr()) return err(mayGrant.error);

    if (current === "owner" && next !== "owner") {
      if ((await otherOwnerCount(tx, ctx.tenantId, row.id)) < 1) {
        return err(new BadRequestError("The last owner cannot be demoted"));
      }
    }

    const [updated] = await tx
      .update(memberships)
      .set({ role: input.role, team: nextTeam, updatedAt: new Date() })
      .where(eq(memberships.id, row.id))
      .returning();
    if (!updated) return err(new SetupError("Failed to update membership"));

    await writeAudit(
      tx,
      ctx,
      "members.update_role",
      row,
      `role ${row.role}->${updated.role}, team ${row.team ?? "none"}->${updated.team ?? "none"}`,
    );
    log.info(
      {
        tenantId: ctx.tenantId,
        membershipId: row.id,
        targetUserId: row.userId,
        actorUserId: ctx.actor.userId,
        from: row.role,
        to: updated.role,
      },
      "Member.services.updateRole",
    );
    return ok(toPublic(updated));
  });
}

async function remove(
  log: Logger,
  ctx: Ctx,
  membershipId: string,
): Promise<Result<RemovedMember, JacklineError>> {
  return db.transaction(async (tx) => {
    const target = await loadTarget(tx, ctx, membershipId, "members:remove");
    if (target.isErr()) return err(target.error);
    const row = target.value;

    if (row.userId === ctx.actor.userId) {
      return err(new BadRequestError("You cannot remove yourself"));
    }
    const current = parseOrgRole(row.role);
    if (!current) return err(new BadRequestError("Unknown role"));

    const actorRole = parseOrgRole(ctx.actor.role);
    const mayTouch = canAssignRole(toActor(ctx.actor, ctx.tenantId), current, row.team);
    if (mayTouch.isErr()) return err(mayTouch.error);
    if (actorRole === "team_admin" && current !== "member") {
      return err(new ForbiddenError("Team admins can only remove members"));
    }

    if (current === "owner") {
      if ((await otherOwnerCount(tx, ctx.tenantId, row.id)) < 1) {
        return err(new BadRequestError("The last owner cannot be removed"));
      }
    }

    // Offboarding (H3): stop every credential that acts as this user here.
    const userConnections = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(and(eq(connections.tenantId, ctx.tenantId), eq(connections.userId, row.userId)));
    const connectionIds = userConnections.map((c) => c.id);

    let gatewayTokensRevoked = 0;
    if (connectionIds.length > 0) {
      await tx
        .update(connections)
        .set({ status: "disabled", updatedAt: new Date() })
        .where(inArray(connections.id, connectionIds));
      const deleted = await tx
        .delete(secrets)
        .where(
          and(
            eq(secrets.tenantId, ctx.tenantId),
            eq(secrets.kind, GATEWAY_TOKEN_KIND),
            inArray(secrets.connectionId, connectionIds),
            isNull(secrets.serverId),
            isNull(secrets.userId),
          ),
        )
        .returning({ id: secrets.id });
      gatewayTokensRevoked = deleted.length;
    }

    const revokedOauth = await tx
      .update(oauthAccessTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(oauthAccessTokens.tenantId, ctx.tenantId),
          eq(oauthAccessTokens.userId, row.userId),
          isNull(oauthAccessTokens.revokedAt),
        ),
      )
      .returning({ id: oauthAccessTokens.id });

    await tx.delete(memberships).where(eq(memberships.id, row.id));

    // Sessions are per user, not per organization: end them only when this
    // was the user's last membership. Otherwise tenant requests already fail
    // because the membership is gone.
    const [{ remaining } = { remaining: 0 }] = await tx
      .select({ remaining: sql<number>`count(*)::int` })
      .from(memberships)
      .where(eq(memberships.userId, row.userId));
    let sessionsEnded = false;
    if (remaining === 0) {
      await tx.delete(session).where(eq(session.userId, row.userId));
      sessionsEnded = true;
    }

    await writeAudit(
      tx,
      ctx,
      "members.remove",
      row,
      `removed role ${row.role}; ${connectionIds.length} connections disabled, ${gatewayTokensRevoked} gateway tokens and ${revokedOauth.length} oauth tokens revoked`,
    );
    log.info(
      {
        tenantId: ctx.tenantId,
        membershipId: row.id,
        targetUserId: row.userId,
        actorUserId: ctx.actor.userId,
        connectionsDisabled: connectionIds.length,
        gatewayTokensRevoked,
        oauthTokensRevoked: revokedOauth.length,
        sessionsEnded,
      },
      "Member.services.remove",
    );
    return ok({
      membershipId: row.id,
      userId: row.userId,
      connectionsDisabled: connectionIds.length,
      gatewayTokensRevoked,
      oauthTokensRevoked: revokedOauth.length,
      sessionsEnded,
    });
  });
}

export const memberServices = { updateRole, remove } as const;
