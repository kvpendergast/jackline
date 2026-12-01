import type { Actor } from "@jackline/authz";
import type { AuthContext } from "../request/types.js";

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
