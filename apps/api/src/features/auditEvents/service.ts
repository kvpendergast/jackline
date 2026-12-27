import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import {
  auditEvents,
  db,
  memberships,
  type AuditEvent as AuditEventRow,
} from "@jackline/db";
import {
  JacklineError,
  NotFoundError,
  type AuditOutcome,
  type CursorPage,
  type PublicAuditEvent,
} from "@jackline/shared";
import {
  decodeCreatedAtIdCursor,
  encodeCreatedAtIdCursor,
  toCursorPage,
  type PaginationQuery,
} from "../../lib/http/pagination.js";
import { grantFor, scopeFilter } from "@jackline/authz";
import { toActor } from "../../lib/authz/actor.js";
import type { ActorAuthz } from "../../lib/authz/teamScope.js";

export type ListAuditEventsQuery = PaginationQuery & {
  connectionId?: string | undefined;
  clientId?: string | undefined;
  userId?: string | undefined;
  toolId?: string | undefined;
  serverId?: string | undefined;
  outcome?: AuditOutcome | undefined;
};

/**
 * Who may see which audit rows (`audit_events:read` scope):
 * - tenant (owner, admin): every row in the tenant.
 * - team (team admin): rows whose subject is in their team.
 * - own (member): only rows where they are the subject.
 * Captured payloads (`requestArgs` / `responseBody`) need
 * `audit_events:read_payload` (owner, admin).
 */
type AuditScope = (
  | { kind: "tenant" }
  | { kind: "team"; team: string }
  | { kind: "self"; userId: string }
) & { includePayloads: boolean };

function resolveAuditScope(
  actor: ActorAuthz,
  tenantId: string,
): Result<AuditScope, JacklineError> {
  const policyActor = toActor(actor, tenantId);
  const filter = scopeFilter(policyActor, "audit_events:read");
  if (filter.isErr()) return err(filter.error);
  const includePayloads = grantFor(policyActor, "audit_events:read_payload") !== null;
  switch (filter.value.kind) {
    case "tenant":
      return ok({ kind: "tenant", includePayloads });
    case "team":
      return ok({ kind: "team", team: filter.value.team, includePayloads });
    case "own":
      return ok({ kind: "self", userId: filter.value.userId, includePayloads });
  }
}

function scopeCondition(tenantId: string, scope: AuditScope) {
  switch (scope.kind) {
    case "tenant":
      return undefined;
    case "self":
      return eq(auditEvents.userId, scope.userId);
    case "team":
      return inArray(
        auditEvents.userId,
        db
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            and(
              eq(memberships.tenantId, tenantId),
              eq(memberships.team, scope.team),
            ),
          ),
      );
  }
}

function toPublicAuditEvent(
  row: AuditEventRow,
  scope: AuditScope,
): PublicAuditEvent {
  const includePayloads = scope.includePayloads;
  return {
    id: row.id,
    tenantId: row.tenantId,
    connectionId: row.connectionId,
    clientId: row.clientId,
    userId: row.userId,
    toolId: row.toolId,
    toolName: row.toolName,
    serverId: row.serverId,
    outcome: row.outcome,
    reason: row.reason,
    requestId: row.requestId,
    latencyMs: row.latencyMs,
    requestArgs: includePayloads ? (row.requestArgs ?? null) : null,
    responseBody: includePayloads ? (row.responseBody ?? null) : null,
    createdAt: row.createdAt.toISOString(),
    clientProtocolVersion: row.clientProtocolVersion,
    clientProtocolEra:
      row.clientProtocolEra === "modern" || row.clientProtocolEra === "legacy"
        ? row.clientProtocolEra
        : null,
    upstreamProtocolVersion: row.upstreamProtocolVersion,
    upstreamProtocolEra:
      row.upstreamProtocolEra === "modern" ||
      row.upstreamProtocolEra === "legacy"
        ? row.upstreamProtocolEra
        : null,
  };
}

async function list(
  log: Logger,
  tenantId: string,
  actor: ActorAuthz,
  query: ListAuditEventsQuery,
): Promise<Result<CursorPage<PublicAuditEvent>, JacklineError>> {
  const scopeResult = resolveAuditScope(actor, tenantId);
  if (scopeResult.isErr()) return err(scopeResult.error);
  const scope = scopeResult.value;

  const conditions = [eq(auditEvents.tenantId, tenantId)];
  const scoped = scopeCondition(tenantId, scope);
  if (scoped) conditions.push(scoped);

  if (query.connectionId) {
    conditions.push(eq(auditEvents.connectionId, query.connectionId));
  }
  if (query.clientId) {
    conditions.push(eq(auditEvents.clientId, query.clientId));
  }
  if (query.userId) {
    conditions.push(eq(auditEvents.userId, query.userId));
  }
  if (query.toolId) {
    conditions.push(eq(auditEvents.toolId, query.toolId));
  }
  if (query.serverId) {
    conditions.push(eq(auditEvents.serverId, query.serverId));
  }
  if (query.outcome) {
    conditions.push(eq(auditEvents.outcome, query.outcome));
  }

  if (query.cursor) {
    const decoded = decodeCreatedAtIdCursor(query.cursor);
    if (decoded.isErr()) return err(decoded.error);

    const createdAt = new Date(decoded.value.createdAt);
    const { id } = decoded.value;
    conditions.push(
      or(
        lt(auditEvents.createdAt, createdAt),
        and(eq(auditEvents.createdAt, createdAt), lt(auditEvents.id, id)),
      )!,
    );
  }

  const rows = await db
    .select()
    .from(auditEvents)
    .where(and(...conditions))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(query.limit + 1);

  const page = toCursorPage(rows, query.limit, (row) =>
    encodeCreatedAtIdCursor({
      createdAt: row.createdAt.toISOString(),
      id: row.id,
    }),
  );

  log.debug(
    {
      tenantId,
      count: page.items.length,
      hasMore: page.nextCursor !== null,
      scope: scope.kind,
    },
    "AuditEvent.services.list",
  );

  return ok({
    items: page.items.map((row) => toPublicAuditEvent(row, scope)),
    nextCursor: page.nextCursor,
  });
}

async function get(
  log: Logger,
  tenantId: string,
  actor: ActorAuthz,
  eventId: string,
): Promise<Result<PublicAuditEvent, JacklineError>> {
  const scopeResult = resolveAuditScope(actor, tenantId);
  if (scopeResult.isErr()) return err(scopeResult.error);
  const scope = scopeResult.value;

  const conditions = [
    eq(auditEvents.id, eventId),
    eq(auditEvents.tenantId, tenantId),
  ];
  const scoped = scopeCondition(tenantId, scope);
  if (scoped) conditions.push(scoped);

  // Out-of-scope rows return the same 404 as missing ones.
  const [row] = await db
    .select()
    .from(auditEvents)
    .where(and(...conditions))
    .limit(1);

  if (!row) {
    return err(new NotFoundError("Audit event not found"));
  }

  log.debug({ eventId, tenantId }, "AuditEvent.services.get");
  return ok(toPublicAuditEvent(row, scope));
}

export const auditEventServices = {
  list,
  get,
} as const;
