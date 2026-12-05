import { err, ok, type Result } from "neverthrow";
import { ForbiddenError, NotFoundError } from "@jackline/shared";
import {
  PERMISSIONS,
  PLATFORM_RESOURCES,
  RESOURCES,
  resourceOf,
  type Permission,
  type Scope,
} from "./catalog.js";
import { ORG_ROLES, ROLE_GRANTS, parseOrgRole, type OrgRole } from "./roles.js";

/**
 * Who is asking. Built from the request's auth context by the caller; this
 * module never touches the DB or the request.
 */
export type Actor = {
  userId: string;
  tenantId: string;
  /** Raw `memberships.role` (legacy values are accepted). */
  role: string;
  team: string | null;
  /**
   * Scopes carried by an API token. `null`/absent = the full role (browser
   * session). Effective access is always role ∩ token scopes, so a token can
   * never exceed its subject (GitHub fine-grained PATs, Stripe restricted keys).
   */
  tokenScopes?: ReadonlySet<Permission> | null;
  /** Deployment operator (platform settings). Never derived from a tenant role. */
  platformOperator?: boolean;
};

/** The object being acted on, as far as authorization cares. */
export type ResourceRef = {
  tenantId: string;
  /** Owning user for scoped resources (`null` = org-managed). */
  ownerUserId?: string | null;
  /** Owner's team for team-scoped checks. */
  team?: string | null;
};

export type ScopeFilter =
  | { kind: "tenant" }
  | { kind: "team"; team: string; userId: string }
  | { kind: "own"; userId: string };

/** Scope this actor holds for `permission`, or `null` when not granted at all. */
export function grantFor(actor: Actor, permission: Permission): Scope | null {
  if (actor.tokenScopes && !actor.tokenScopes.has(permission)) return null;
  if (PLATFORM_RESOURCES.has(resourceOf(permission))) {
    return actor.platformOperator === true ? "tenant" : null;
  }
  const role = parseOrgRole(actor.role);
  if (!role) return null;
  return ROLE_GRANTS[role][permission] ?? null;
}

function inScope(actor: Actor, scope: Scope, resource: ResourceRef): boolean {
  if (scope === "tenant") return true;
  const isOwner =
    resource.ownerUserId != null && resource.ownerUserId === actor.userId;
  if (scope === "own") return isOwner;
  return (
    isOwner ||
    (actor.team !== null &&
      resource.team != null &&
      resource.team === actor.team)
  );
}

/**
 * Decide whether `actor` may perform `permission` (on `resource`, when given).
 *
 * - No grant → 403 (function-level, OWASP API5 BFLA).
 * - Resource in another tenant → 404.
 * - Grant exists but the object is out of scope → 404 when the actor cannot
 *   even read it (don't confirm the id exists, OWASP API1 BOLA), else 403.
 *
 * Returns the scope that allowed the call.
 */
export function authorize(
  actor: Actor,
  permission: Permission,
  resource?: ResourceRef,
): Result<Scope, ForbiddenError | NotFoundError> {
  const scope = grantFor(actor, permission);
  if (!scope) {
    return err(new ForbiddenError(`Missing permission ${permission}`));
  }
  if (!resource) return ok(scope);
  if (resource.tenantId !== actor.tenantId) {
    return err(new NotFoundError("Not found"));
  }
  if (scope === "team" && actor.team === null && resource.ownerUserId !== actor.userId) {
    return err(new ForbiddenError("Team-scoped role requires a team"));
  }
  if (inScope(actor, scope, resource)) return ok(scope);

  const resourceName = resourceOf(permission);
  const readPermission = `${resourceName}:read` as Permission;
  const hasRead = (RESOURCES[resourceName] as readonly string[]).includes("read");
  const readScope = hasRead ? grantFor(actor, readPermission) : null;
  if (readScope && inScope(actor, readScope, resource)) {
    return err(new ForbiddenError(`Missing permission ${permission} on this resource`));
  }
  return err(new NotFoundError("Not found"));
}

/**
 * Row filter for list endpoints, so lists can't leak what `authorize` would
 * refuse one by one (the shape of review finding H2).
 */
export function scopeFilter(
  actor: Actor,
  permission: Permission,
): Result<ScopeFilter, ForbiddenError> {
  const scope = grantFor(actor, permission);
  if (!scope) {
    return err(new ForbiddenError(`Missing permission ${permission}`));
  }
  if (scope === "tenant") return ok({ kind: "tenant" });
  if (scope === "own") return ok({ kind: "own", userId: actor.userId });
  if (!actor.team) {
    return err(new ForbiddenError("Team-scoped role requires a team"));
  }
  return ok({ kind: "team", team: actor.team, userId: actor.userId });
}

/**
 * Role-escalation rules for invites and role changes: nobody grants a role
 * above their own; team admins only within their team; only owners mint
 * owners (Linear/Stripe pattern).
 */
const ASSIGNABLE: Readonly<Record<OrgRole, readonly OrgRole[]>> = {
  owner: ORG_ROLES,
  admin: ["admin", "team_admin", "member"],
  team_admin: ["team_admin", "member"],
  member: [],
};

export function canAssignRole(
  actor: Actor,
  target: OrgRole,
  targetTeam: string | null = null,
): Result<void, ForbiddenError> {
  const role = parseOrgRole(actor.role);
  if (!role || !ASSIGNABLE[role].includes(target)) {
    return err(new ForbiddenError(`Cannot assign role ${target}`));
  }
  if (role === "team_admin") {
    if (!actor.team) {
      return err(new ForbiddenError("Team-scoped role requires a team"));
    }
    if (targetTeam !== actor.team) {
      return err(new ForbiddenError("Team admins can only assign roles in their team"));
    }
  }
  return ok(undefined);
}

/** Every permission the actor holds, with its scope (for `/me` and UI hints). */
export function effectivePermissions(
  actor: Actor,
): Partial<Record<Permission, Scope>> {
  const out: Partial<Record<Permission, Scope>> = {};
  for (const permission of PERMISSIONS) {
    const scope = grantFor(actor, permission);
    if (scope) out[permission] = scope;
  }
  return out;
}
