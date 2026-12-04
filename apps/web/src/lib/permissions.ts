import {
  canAssignRole,
  ORG_ROLES,
  type OrgRole,
  type Permission,
  type Scope,
} from "@jackline/authz";

/** `resource:action` -> scope, as returned per membership by `GET /me`. */
export type PermissionGrants = Readonly<Partial<Record<Permission, Scope>>>;

/** The object a permission is checked against (omit for "can I use this feature at all?"). */
export type PermissionResource = {
  ownerUserId?: string | null;
  team?: string | null;
};

export type PermissionSubject = {
  userId: string | null;
  team: string | null;
  grants: PermissionGrants;
};

/**
 * UI mirror of `authorize` in `@jackline/authz`. The server is the authority;
 * this only decides what to show. Without a `resource` it answers "does the
 * role grant this at all"; with one it applies the own / team / tenant scope.
 */
export function canWith(
  subject: PermissionSubject,
  permission: Permission,
  resource?: PermissionResource,
): boolean {
  const scope = subject.grants[permission];
  if (!scope) return false;
  if (!resource || scope === "tenant") return true;
  const isOwner =
    resource.ownerUserId != null &&
    subject.userId != null &&
    resource.ownerUserId === subject.userId;
  if (scope === "own") return isOwner;
  return (
    isOwner ||
    (subject.team != null &&
      resource.team != null &&
      resource.team === subject.team)
  );
}

/**
 * Anyone who administers part of the organization (owner, admin, team admin)
 * can decide access requests; plain members cannot. Drives the Admin view.
 */
export const ADMIN_CONSOLE_PERMISSION: Permission = "access_requests:decide";

export const ROLE_LABELS = {
  owner: "Owner",
  admin: "Admin",
  team_admin: "Team admin",
  member: "Member",
} as const;

export function roleLabel(role: string): string {
  return (ROLE_LABELS as Record<string, string>)[role] ?? role;
}

/** Roles the actor may grant (mirrors `canAssignRole`; the server re-checks). */
export function assignableRoles(actor: {
  userId: string;
  role: string;
  team: string | null;
}): OrgRole[] {
  const policyActor = { ...actor, tenantId: "" };
  return ORG_ROLES.filter((role) =>
    canAssignRole(policyActor, role, actor.team).isOk(),
  );
}

/**
 * Roles the actor may set as a client's `apiRole`. Same as `assignableRoles`,
 * except a member may choose `member` so they can create interactive clients
 * (apiRole is unused until credentials are minted).
 */
export function assignableClientRoles(actor: {
  userId: string;
  role: string;
  team: string | null;
}): OrgRole[] {
  const roles = assignableRoles(actor);
  if (roles.length === 0 && actor.role === "member") return ["member"];
  return roles;
}

export function roleNeedsTeam(role: string): boolean {
  return role === "team_admin" || role === "member";
}

