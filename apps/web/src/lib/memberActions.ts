import { canAssignRole, ORG_ROLES, parseOrgRole, type OrgRole } from "@jackline/authz";
import { canWith, type PermissionSubject } from "./permissions";

export type MemberRow = {
  membershipId: string;
  userId: string;
  email: string;
  name: string;
  role: string;
  team: string | null;
};

export type MemberActor = PermissionSubject & { role: string };

export type MemberAction =
  | { allowed: true }
  | { allowed: false; reason: string };

const ALLOWED: MemberAction = { allowed: true };

function policyActor(actor: MemberActor) {
  return {
    userId: actor.userId ?? "",
    tenantId: "",
    role: actor.role,
    team: actor.team,
    tokenScopes: null,
  };
}

function countOwners(rows: readonly MemberRow[]): number {
  return rows.filter((r) => parseOrgRole(r.role) === "owner").length;
}

/**
 * Whether the signed-in actor may change `target`'s role or remove them.
 * Mirrors the server rules (`members` service) so controls are disabled with
 * the reason instead of failing; the API remains the authority and its 400/403
 * messages are still shown if the two ever disagree.
 */
export function memberActionState(
  actor: MemberActor,
  target: MemberRow,
  rows: readonly MemberRow[],
): { changeRole: MemberAction; remove: MemberAction } {
  const resource = { team: target.team };
  const isSelf = actor.userId !== null && target.userId === actor.userId;
  const current = parseOrgRole(target.role);
  const actorRole = parseOrgRole(actor.role);
  const mayTouch =
    current !== null && canAssignRole(policyActor(actor), current, target.team).isOk();

  const shared = (): MemberAction | null => {
    if (!current) return { allowed: false, reason: "Unknown role" };
    if (!mayTouch) {
      if (current === "owner") return { allowed: false, reason: "Only owners can change owners" };
      if (actorRole === "team_admin") {
        return { allowed: false, reason: "Team admins can only manage their own team" };
      }
      return { allowed: false, reason: "Your role cannot manage this member" };
    }
    return null;
  };
  const lastOwner =
    current === "owner" && countOwners(rows) <= 1
      ? ({ allowed: false, reason: "The last owner cannot be changed or removed" } as const)
      : null;

  let changeRole: MemberAction = ALLOWED;
  if (!canWith(actor, "members:update_role", resource)) {
    changeRole = { allowed: false, reason: "You don't have permission to change roles" };
  } else if (isSelf) {
    changeRole = { allowed: false, reason: "You cannot change your own role" };
  } else {
    changeRole = shared() ?? lastOwner ?? ALLOWED;
  }

  let remove: MemberAction = ALLOWED;
  if (!canWith(actor, "members:remove", resource)) {
    remove = { allowed: false, reason: "You don't have permission to remove members" };
  } else if (isSelf) {
    remove = { allowed: false, reason: "You cannot remove yourself" };
  } else if (actorRole === "team_admin" && current !== "member") {
    remove = { allowed: false, reason: "Team admins can only remove members" };
  } else {
    remove = shared() ?? lastOwner ?? ALLOWED;
  }
  return { changeRole, remove };
}

/** Roles the actor may set on `target` (they must also be able to grant them). */
export function roleChoicesFor(actor: MemberActor, target: MemberRow): OrgRole[] {
  return ORG_ROLES.filter((role) => {
    const team = role === "owner" || role === "admin" ? null : target.team ?? actor.team;
    return canAssignRole(policyActor(actor), role, team).isOk();
  });
}

export function roleNeedsTeam(role: string): boolean {
  return role === "team_admin" || role === "member";
}

/** Plain-language list of what removal revoked, from the API's counts. */
export function removalSummary(result: {
  connectionsDisabled: number;
  gatewayTokensRevoked: number;
  oauthTokensRevoked: number;
  sessionsEnded: boolean;
}): string[] {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    `${plural(result.connectionsDisabled, "connection", "connections")} disabled`,
    `${plural(result.gatewayTokensRevoked, "gateway token", "gateway tokens")} revoked`,
    `${plural(result.oauthTokensRevoked, "OAuth token", "OAuth tokens")} revoked`,
    result.sessionsEnded
      ? "Signed out everywhere (this was their only organization)"
      : "Still a member of another organization, so their sign-in stays active there",
  ];
}
