import { effectivePermissions, ORG_ROLES, type OrgRole } from "@jackline/authz";
import type { PermissionSubject } from "./permissions.js";

export const ROLES_FOR_TEST: readonly OrgRole[] = ORG_ROLES;

/** Grants exactly as `GET /me` would return them for `role` (shared policy). */
export function subjectFor(
  role: OrgRole,
  options: { userId?: string; team?: string | null } = {},
): PermissionSubject {
  const userId = options.userId ?? "user-1";
  const team = options.team ?? (role === "team_admin" ? "red" : null);
  return {
    userId,
    team,
    grants: effectivePermissions({
      userId,
      tenantId: "tenant-1",
      role,
      team,
      tokenScopes: null,
    }),
  };
}
