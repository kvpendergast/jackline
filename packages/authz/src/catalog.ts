/**
 * Permission catalog: the only vocabulary org roles, API tokens and routes may
 * use. Permissions are `resource:action`; a role grants each one at a scope
 * (`own` ⊂ `team` ⊂ `tenant`). Resource names match the API path nouns.
 *
 * Sensitive operations get their own action instead of hiding inside
 * `update` (e.g. `secrets:reveal`, `connections:update_status`), following
 * OWASP's least-privilege guidance and GitHub/Stripe permission catalogs.
 */
export const RESOURCES = {
  members: [
    "read",
    "read_directory",
    "list_memberships",
    "invite",
    "update_role",
    "remove",
    "create_service",
  ],
  invites: ["read", "create", "revoke"],
  connections: [
    "read",
    "create",
    "update_status",
    "delete",
    "assign_tool_roles",
    "override_tools",
    "toggle_tools",
  ],
  connection_credentials: ["read", "create", "revoke"],
  clients: ["read", "create", "update", "delete", "manage_credentials", "set_service_role"],
  access_requests: ["read", "create", "cancel", "decide"],
  audit_events: ["read", "read_payload"],
  servers: ["read", "create", "update", "delete", "sync"],
  tools: ["read", "create", "update", "delete", "review"],
  tool_roles: ["read", "manage"],
  oauth_apps: ["read", "manage"],
  secrets: ["read", "manage", "reveal"],
  agents: ["read", "create", "update", "publish", "pause", "manage_trust", "read_transcript"],
  chat: ["use"],
  chat_settings: ["read", "manage"],
  sso: ["manage"],
  scim: ["manage"],
  activity_log: ["read"],
  platform_email: ["manage"],
} as const;

export type Resource = keyof typeof RESOURCES;
export type Action<R extends Resource = Resource> = (typeof RESOURCES)[R][number];
export type Permission = {
  [R in Resource]: `${R}:${(typeof RESOURCES)[R][number]}`;
}[Resource];

export type Scope = "own" | "team" | "tenant";
export const SCOPES: readonly Scope[] = ["own", "team", "tenant"];

/**
 * Resources whose rows have an owner (and therefore a team via the owner's
 * membership). Everything else is a tenant-wide catalog object and is only
 * ever granted at `tenant` scope.
 */
export const SCOPED_RESOURCES: ReadonlySet<Resource> = new Set<Resource>([
  "members",
  "invites",
  "connections",
  "connection_credentials",
  "clients",
  "access_requests",
  "audit_events",
  "agents",
  "activity_log",
]);

/**
 * Deployment-level permissions. Never granted by a tenant role; only by the
 * platform-operator flag on the actor (multi-tenant isolation, review N1).
 */
export const PLATFORM_RESOURCES: ReadonlySet<Resource> = new Set<Resource>([
  "platform_email",
]);

export const PERMISSIONS: readonly Permission[] = (
  Object.keys(RESOURCES) as Resource[]
).flatMap((resource) =>
  RESOURCES[resource].map((action) => `${resource}:${action}` as Permission),
);

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}

export function resourceOf(permission: Permission): Resource {
  return permission.slice(0, permission.indexOf(":")) as Resource;
}

export function scopeRank(scope: Scope): number {
  return SCOPES.indexOf(scope);
}

/** `true` when `granted` covers `required` (tenant ⊇ team ⊇ own). */
export function scopeCovers(granted: Scope, required: Scope): boolean {
  return scopeRank(granted) >= scopeRank(required);
}
