import {
  PLATFORM_RESOURCES,
  SCOPED_RESOURCES,
  resourceOf,
  scopeRank,
  type Permission,
  type Scope,
} from "./catalog.js";

/**
 * Built-in org roles, most to least privileged. Each inherits everything the
 * next one down has (NIST RBAC role hierarchy); Linear/Slack/GitHub use the
 * same Owner → Admin → (team admin) → Member shape.
 */
export const ORG_ROLES = ["owner", "admin", "team_admin", "member"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

/**
 * Stored `memberships.role` / `clients.api_role` values that predate org
 * roles. Until the data migration (rollout step 5) every `full_admin` maps to
 * `owner` so nobody loses access; tenant creators stay owners afterwards and
 * other full admins become `admin`.
 */
export const LEGACY_ROLE_ALIASES: Readonly<Record<string, OrgRole>> = {
  full_admin: "owner",
  delegated_admin: "team_admin",
};

export function parseOrgRole(raw: string): OrgRole | null {
  if ((ORG_ROLES as readonly string[]).includes(raw)) return raw as OrgRole;
  return LEGACY_ROLE_ALIASES[raw] ?? null;
}

export type RoleGrants = Readonly<Partial<Record<Permission, Scope>>>;

const MEMBER: RoleGrants = {
  // People: own profile; directory is names only (no emails).
  "members:read": "own",
  "members:read_directory": "tenant",
  "connections:read": "own",
  "connections:create": "own",
  "connections:delete": "own",
  "connections:toggle_tools": "own",
  "connection_credentials:read": "own",
  "connection_credentials:create": "own",
  "connection_credentials:revoke": "own",
  "clients:read": "own",
  "clients:create": "own",
  "clients:update": "own",
  "clients:delete": "own",
  "access_requests:read": "own",
  "access_requests:create": "own",
  "access_requests:cancel": "own",
  "audit_events:read": "own",
  // Catalog the member needs to connect and request access.
  "servers:read": "tenant",
  "tools:read": "tenant",
  "tool_roles:read": "tenant",
  "agents:read": "own",
  "agents:create": "own",
  "agents:update": "own",
  "agents:publish": "own",
  "agents:pause": "own",
  "agents:manage_trust": "own",
  // Transcripts stay owner-only for every role (privacy default).
  "agents:read_transcript": "own",
  "chat:use": "tenant",
};

const TEAM_ADMIN_EXTRA: RoleGrants = {
  "members:read": "team",
  // Full membership list (emails, roles, teams); admin tiers only.
  "members:list_memberships": "team",
  "members:invite": "team",
  "members:update_role": "team",
  "members:remove": "team",
  "invites:read": "team",
  "invites:create": "team",
  "invites:revoke": "team",
  "connections:read": "team",
  "connections:create": "team",
  "connections:update_status": "team",
  "connections:delete": "team",
  "connections:assign_tool_roles": "team",
  "connections:override_tools": "team",
  // Admins may see and revoke others' gateway tokens but never mint them.
  "connection_credentials:read": "team",
  "connection_credentials:revoke": "team",
  "clients:read": "team",
  "clients:create": "team",
  "clients:update": "team",
  "clients:delete": "team",
  "access_requests:read": "team",
  "access_requests:cancel": "team",
  "access_requests:decide": "team",
  "audit_events:read": "team",
  // Kill switch on members' agents (pause, revoke trust grants).
  "agents:read": "team",
  "agents:pause": "team",
  "agents:manage_trust": "team",
  "oauth_apps:read": "tenant",
  "activity_log:read": "team",
};

const ADMIN_EXTRA: RoleGrants = {
  ...widen(TEAM_ADMIN_EXTRA, "tenant"),
  "members:create_service": "tenant",
  "servers:create": "tenant",
  "servers:update": "tenant",
  "servers:delete": "tenant",
  "servers:sync": "tenant",
  "tools:create": "tenant",
  "tools:update": "tenant",
  "tools:delete": "tenant",
  "tools:review": "tenant",
  "tool_roles:manage": "tenant",
  "oauth_apps:manage": "tenant",
  "secrets:read": "tenant",
  "secrets:manage": "tenant",
  "clients:manage_credentials": "tenant",
  "audit_events:read_payload": "tenant",
  "chat_settings:read": "tenant",
  "chat_settings:manage": "tenant",
};

const OWNER_EXTRA: RoleGrants = {
  "secrets:reveal": "tenant",
  "sso:manage": "tenant",
  "scim:manage": "tenant",
  "clients:set_service_role": "tenant",
};

/** Raise every scoped grant to `scope` (own-only grants such as transcripts are kept). */
function widen(grants: RoleGrants, scope: Scope): RoleGrants {
  const out: Partial<Record<Permission, Scope>> = {};
  for (const [permission, granted] of Object.entries(grants) as [Permission, Scope][]) {
    out[permission] = granted === "own" ? granted : scope;
  }
  return out;
}

/** Union of grant sets; the wider scope wins. */
function merge(...sets: RoleGrants[]): RoleGrants {
  const out: Partial<Record<Permission, Scope>> = {};
  for (const set of sets) {
    for (const [permission, scope] of Object.entries(set) as [Permission, Scope][]) {
      const existing = out[permission];
      if (!existing || scopeRank(scope) > scopeRank(existing)) {
        out[permission] = scope;
      }
    }
  }
  return out;
}

const teamAdmin = merge(MEMBER, TEAM_ADMIN_EXTRA);
const admin = merge(teamAdmin, ADMIN_EXTRA);
const owner = merge(admin, OWNER_EXTRA);

export const ROLE_GRANTS: Readonly<Record<OrgRole, RoleGrants>> = {
  owner,
  admin,
  team_admin: teamAdmin,
  member: merge(MEMBER),
};

/**
 * Invariants checked at import (and in tests): unscoped catalog resources are
 * only ever granted at `tenant`, and platform permissions never come from a
 * tenant role. A violation is a programming error in this file.
 */
export function validateRoleGrants(
  table: Readonly<Record<OrgRole, RoleGrants>> = ROLE_GRANTS,
): string[] {
  const problems: string[] = [];
  for (const role of ORG_ROLES) {
    for (const [permission, scope] of Object.entries(table[role]) as [Permission, Scope][]) {
      const resource = resourceOf(permission);
      if (PLATFORM_RESOURCES.has(resource)) {
        problems.push(`${role} grants platform permission ${permission}`);
      }
      if (!SCOPED_RESOURCES.has(resource) && scope !== "tenant") {
        problems.push(`${role} grants unscoped ${permission} at ${scope}`);
      }
    }
  }
  return problems;
}
