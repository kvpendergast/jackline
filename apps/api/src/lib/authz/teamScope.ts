import { err, ok, type Result } from "neverthrow";
import { parseOrgRole } from "@jackline/authz";
import { ForbiddenError, type JacklineError } from "@jackline/shared";

/** Caller membership used for team-scoped and ownership authz. */
export type ActorAuthz = {
  userId: string;
  role: string;
  team: string | null;
};

/** Owner, admin or team admin (legacy: full_admin / delegated_admin). */
export function isAdminRole(role: string): boolean {
  const parsed = parseOrgRole(role);
  return parsed === "owner" || parsed === "admin" || parsed === "team_admin";
}

/**
 * Returns a team name to filter by for team admins, or `null` for owners and
 * admins (no filter). Errors if a team admin has no team. Members get `null`
 * here: callers apply self-ownership filters.
 */
export function resolveTeamFilter(
  actor: ActorAuthz,
): Result<string | null, JacklineError> {
  if (parseOrgRole(actor.role) === "team_admin") {
    if (!actor.team) {
      return err(new ForbiddenError("team admin must belong to a team"));
    }
    return ok(actor.team);
  }
  return ok(null);
}
