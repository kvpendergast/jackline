import type { Actor, Permission, Scope } from "@jackline/authz";
import { grantFor } from "@jackline/authz";
import type { AuthContext } from "../request/types.js";
import type { ActorAuthz } from "./teamScope.js";

/**
 * Policy actor for a tenant request. Token scopes aren't enforced yet
 * (rollout step 6), so bearer tokens act with their subject's full role.
 */
export function actorFromAuth(
  auth: AuthContext,
  options: { platformOperator: boolean },
): Actor {
  return {
    userId: auth.userId,
    tenantId: auth.tenantId,
    role: auth.membership.role,
    team: auth.membership.team,
    tokenScopes: null,
    platformOperator: options.platformOperator,
  };
}

/** Lift the service-level `ActorAuthz` into a policy `Actor` for `tenantId`. */
export function toActor(actor: ActorAuthz, tenantId: string): Actor {
  return {
    userId: actor.userId,
    tenantId,
    role: actor.role,
    team: actor.team,
    tokenScopes: null,
  };
}

/** Scope `actor` holds for `permission` (`null` = not granted). */
export function scopeOf(
  actor: ActorAuthz,
  tenantId: string,
  permission: Permission,
): Scope | null {
  return grantFor(toActor(actor, tenantId), permission);
}
