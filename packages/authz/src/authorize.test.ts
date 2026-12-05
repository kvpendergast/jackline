import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ForbiddenError, NotFoundError } from "@jackline/shared";
import {
  ORG_ROLES,
  PERMISSIONS,
  ROLE_GRANTS,
  authorize,
  canAssignRole,
  effectivePermissions,
  grantFor,
  isPermission,
  parseOrgRole,
  scopeCovers,
  scopeFilter,
  validateRoleGrants,
  type Actor,
  type OrgRole,
  type Permission,
  type Scope,
} from "./index.js";

const TENANT = "tenant-a";
const OTHER_TENANT = "tenant-b";

function actor(role: string, overrides: Partial<Actor> = {}): Actor {
  return {
    userId: `user-${role}`,
    tenantId: TENANT,
    role,
    team: role === "team_admin" || role === "delegated_admin" ? "red" : null,
    ...overrides,
  };
}

/**
 * The full role × permission matrix (T = tenant, Tm = team, O = own, - = none).
 * Changing a grant means changing this table on purpose; review it like a
 * security diff. Columns: owner, admin, team_admin, member.
 */
const MATRIX: Record<Permission, [string, string, string, string]> = {
  "members:read"                      : ["T" , "T" , "Tm", "O" ],
  "members:read_directory"            : ["T" , "T" , "T" , "T" ],
  "members:list_memberships"          : ["T" , "T" , "Tm", "-" ],
  "members:invite"                    : ["T" , "T" , "Tm", "-" ],
  "members:update_role"               : ["T" , "T" , "Tm", "-" ],
  "members:remove"                    : ["T" , "T" , "Tm", "-" ],
  "members:create_service"            : ["T" , "T" , "-" , "-" ],
  "invites:read"                      : ["T" , "T" , "Tm", "-" ],
  "invites:create"                    : ["T" , "T" , "Tm", "-" ],
  "invites:revoke"                    : ["T" , "T" , "Tm", "-" ],
  "connections:read"                  : ["T" , "T" , "Tm", "O" ],
  "connections:create"                : ["T" , "T" , "Tm", "O" ],
  "connections:update_status"         : ["T" , "T" , "Tm", "-" ],
  "connections:delete"                : ["T" , "T" , "Tm", "O" ],
  "connections:assign_tool_roles"     : ["T" , "T" , "Tm", "-" ],
  "connections:override_tools"        : ["T" , "T" , "Tm", "-" ],
  "connections:toggle_tools"          : ["O" , "O" , "O" , "O" ],
  "connection_credentials:read"       : ["T" , "T" , "Tm", "O" ],
  "connection_credentials:create"     : ["O" , "O" , "O" , "O" ],
  "connection_credentials:revoke"     : ["T" , "T" , "Tm", "O" ],
  "clients:read"                      : ["T" , "T" , "Tm", "O" ],
  "clients:create"                    : ["T" , "T" , "Tm", "O" ],
  "clients:update"                    : ["T" , "T" , "Tm", "O" ],
  "clients:delete"                    : ["T" , "T" , "Tm", "O" ],
  "clients:manage_credentials"        : ["T" , "T" , "-" , "-" ],
  "clients:set_service_role"          : ["T" , "-" , "-" , "-" ],
  "access_requests:read"              : ["T" , "T" , "Tm", "O" ],
  "access_requests:create"            : ["O" , "O" , "O" , "O" ],
  "access_requests:cancel"            : ["T" , "T" , "Tm", "O" ],
  "access_requests:decide"            : ["T" , "T" , "Tm", "-" ],
  "audit_events:read"                 : ["T" , "T" , "Tm", "O" ],
  "audit_events:read_payload"         : ["T" , "T" , "-" , "-" ],
  "servers:read"                      : ["T" , "T" , "T" , "T" ],
  "servers:create"                    : ["T" , "T" , "-" , "-" ],
  "servers:update"                    : ["T" , "T" , "-" , "-" ],
  "servers:delete"                    : ["T" , "T" , "-" , "-" ],
  "servers:sync"                      : ["T" , "T" , "-" , "-" ],
  "tools:read"                        : ["T" , "T" , "T" , "T" ],
  "tools:create"                      : ["T" , "T" , "-" , "-" ],
  "tools:update"                      : ["T" , "T" , "-" , "-" ],
  "tools:delete"                      : ["T" , "T" , "-" , "-" ],
  "tools:review"                      : ["T" , "T" , "-" , "-" ],
  "tool_roles:read"                   : ["T" , "T" , "T" , "T" ],
  "tool_roles:manage"                 : ["T" , "T" , "-" , "-" ],
  "oauth_apps:read"                   : ["T" , "T" , "T" , "-" ],
  "oauth_apps:manage"                 : ["T" , "T" , "-" , "-" ],
  "secrets:read"                      : ["T" , "T" , "-" , "-" ],
  "secrets:manage"                    : ["T" , "T" , "-" , "-" ],
  "secrets:reveal"                    : ["T" , "-" , "-" , "-" ],
  "agents:read"                       : ["T" , "T" , "Tm", "O" ],
  "agents:create"                     : ["O" , "O" , "O" , "O" ],
  "agents:update"                     : ["O" , "O" , "O" , "O" ],
  "agents:publish"                    : ["O" , "O" , "O" , "O" ],
  "agents:pause"                      : ["T" , "T" , "Tm", "O" ],
  "agents:manage_trust"               : ["T" , "T" , "Tm", "O" ],
  "agents:read_transcript"            : ["O" , "O" , "O" , "O" ],
  "chat:use"                          : ["T" , "T" , "T" , "T" ],
  "chat_settings:read"                : ["T" , "T" , "-" , "-" ],
  "chat_settings:manage"              : ["T" , "T" , "-" , "-" ],
  "sso:manage"                        : ["T" , "-" , "-" , "-" ],
  "scim:manage"                       : ["T" , "-" , "-" , "-" ],
  "activity_log:read"                 : ["T" , "T" , "Tm", "-" ],
  "platform_email:manage"             : ["-" , "-" , "-" , "-" ],
};

const ABBREV: Record<string, Scope | null> = { T: "tenant", Tm: "team", O: "own", "-": null };

describe("catalog", () => {
  it("permission strings are resource:action and unique", () => {
    assert.equal(new Set(PERMISSIONS).size, PERMISSIONS.length);
    for (const p of PERMISSIONS) assert.match(p, /^[a-z_]+:[a-z_]+$/);
    assert.equal(isPermission("connections:read"), true);
    assert.equal(isPermission("connections:explode"), false);
  });

  it("scopes nest tenant ⊇ team ⊇ own", () => {
    assert.equal(scopeCovers("tenant", "own"), true);
    assert.equal(scopeCovers("team", "own"), true);
    assert.equal(scopeCovers("own", "team"), false);
    assert.equal(scopeCovers("team", "tenant"), false);
  });
});

describe("role matrix", () => {
  it("covers every permission in the catalog", () => {
    assert.deepEqual(Object.keys(MATRIX).sort(), [...PERMISSIONS].sort());
  });

  for (const [index, role] of ORG_ROLES.entries()) {
    it(`${role} grants exactly the documented matrix`, () => {
      for (const permission of PERMISSIONS) {
        const expected = ABBREV[MATRIX[permission][index]!];
        assert.equal(
          ROLE_GRANTS[role][permission] ?? null,
          expected,
          `${role} ${permission}`,
        );
        assert.equal(grantFor(actor(role), permission), expected, `${role} ${permission} via grantFor`);
      }
    });
  }

  it("is a hierarchy: each role covers the one below it", () => {
    for (let i = 0; i < ORG_ROLES.length - 1; i += 1) {
      const senior = ORG_ROLES[i]!;
      const junior = ORG_ROLES[i + 1]!;
      for (const [permission, scope] of Object.entries(ROLE_GRANTS[junior]) as [Permission, Scope][]) {
        const seniorScope = ROLE_GRANTS[senior][permission];
        assert.ok(seniorScope, `${senior} lacks ${permission} that ${junior} has`);
        assert.ok(scopeCovers(seniorScope, scope), `${senior} ${permission} narrower than ${junior}`);
      }
    }
  });

  it("passes structural invariants", () => {
    assert.deepEqual(validateRoleGrants(), []);
  });

  it("validateRoleGrants catches unscoped or platform grants", () => {
    const broken = {
      ...ROLE_GRANTS,
      member: { ...ROLE_GRANTS.member, "servers:read": "own", "platform_email:manage": "tenant" },
    } as typeof ROLE_GRANTS;
    assert.equal(validateRoleGrants(broken).length, 2);
  });
});

describe("legacy roles", () => {
  it("maps stored roles onto org roles", () => {
    assert.equal(parseOrgRole("full_admin"), "owner");
    assert.equal(parseOrgRole("delegated_admin"), "team_admin");
    assert.equal(parseOrgRole("member"), "member");
    assert.equal(parseOrgRole("admin"), "admin");
    assert.equal(parseOrgRole("superuser"), null);
  });

  it("legacy full_admin keeps every owner permission", () => {
    assert.deepEqual(effectivePermissions(actor("full_admin")), effectivePermissions(actor("owner")));
  });

  it("unknown roles get nothing (deny by default)", () => {
    assert.deepEqual(effectivePermissions(actor("superuser")), {});
    assert.ok(authorize(actor("superuser"), "servers:read").isErr());
  });
});

describe("authorize", () => {
  const member = actor("member", { userId: "m1" });
  const teamAdmin = actor("team_admin", { userId: "ta1", team: "red" });
  const admin = actor("admin", { userId: "a1" });

  it("function-level deny is 403", () => {
    const result = authorize(member, "secrets:read");
    assert.ok(result.isErr());
    assert.ok(result.error instanceof ForbiddenError);
  });

  it("allows without a resource when any scope is granted", () => {
    assert.equal(authorize(member, "connections:read")._unsafeUnwrap(), "own");
  });

  it("other tenant is always 404, even for owners", () => {
    const result = authorize(actor("owner"), "connections:read", { tenantId: OTHER_TENANT, ownerUserId: "x" });
    assert.ok(result.isErr());
    assert.ok(result.error instanceof NotFoundError);
  });

  it("member: own yes, someone else's is 404 (no existence leak)", () => {
    assert.ok(authorize(member, "connections:delete", { tenantId: TENANT, ownerUserId: "m1" }).isOk());
    const result = authorize(member, "connections:delete", { tenantId: TENANT, ownerUserId: "m2", team: null });
    assert.ok(result.isErr());
    assert.ok(result.error instanceof NotFoundError);
  });

  it("member cannot quarantine even their own connection (H1)", () => {
    const result = authorize(member, "connections:update_status", { tenantId: TENANT, ownerUserId: "m1" });
    assert.ok(result.isErr());
    assert.ok(result.error instanceof ForbiddenError);
  });

  it("team admin: in team yes, other team 404, own row yes", () => {
    assert.ok(authorize(teamAdmin, "connections:update_status", { tenantId: TENANT, ownerUserId: "m1", team: "red" }).isOk());
    const other = authorize(teamAdmin, "connections:update_status", { tenantId: TENANT, ownerUserId: "m2", team: "blue" });
    assert.ok(other.isErr());
    assert.ok(other.error instanceof NotFoundError);
    assert.ok(authorize(teamAdmin, "connections:delete", { tenantId: TENANT, ownerUserId: "ta1", team: null }).isOk());
  });

  it("team admin without a team is refused for others' rows", () => {
    const orphan = actor("team_admin", { team: null });
    const result = authorize(orphan, "connections:read", { tenantId: TENANT, ownerUserId: "m1", team: "red" });
    assert.ok(result.isErr());
    assert.ok(result.error instanceof ForbiddenError);
  });

  it("readable but not writable is 403, not 404", () => {
    // Admins can read any connection credential but only mint on their own connection.
    const result = authorize(admin, "connection_credentials:create", { tenantId: TENANT, ownerUserId: "m1" });
    assert.ok(result.isErr());
    assert.ok(result.error instanceof ForbiddenError);
  });

  it("transcripts stay owner-only for admins", () => {
    const result = authorize(admin, "agents:read_transcript", { tenantId: TENANT, ownerUserId: "m1" });
    assert.ok(result.isErr());
    assert.ok(authorize(admin, "agents:pause", { tenantId: TENANT, ownerUserId: "m1" }).isOk());
  });

  it("org-managed rows (null owner) need tenant scope", () => {
    assert.ok(authorize(member, "clients:update", { tenantId: TENANT, ownerUserId: null }).isErr());
    assert.ok(authorize(admin, "clients:update", { tenantId: TENANT, ownerUserId: null }).isOk());
  });

  it("token scopes intersect with the role", () => {
    const scoped = { ...admin, tokenScopes: new Set<Permission>(["connections:read"]) };
    assert.equal(grantFor(scoped, "connections:read"), "tenant");
    assert.equal(grantFor(scoped, "servers:create"), null);
    // A scope the role doesn't have adds nothing.
    const memberToken = { ...member, tokenScopes: new Set<Permission>(["secrets:read"]) };
    assert.equal(grantFor(memberToken, "secrets:read"), null);
  });

  it("platform permissions come only from the operator flag", () => {
    assert.equal(grantFor(actor("owner"), "platform_email:manage"), null);
    assert.equal(grantFor(actor("member", { platformOperator: true }), "platform_email:manage"), "tenant");
  });
});

describe("scopeFilter", () => {
  it("returns tenant / team / own filters", () => {
    assert.deepEqual(scopeFilter(actor("owner"), "audit_events:read")._unsafeUnwrap(), { kind: "tenant" });
    assert.deepEqual(
      scopeFilter(actor("delegated_admin", { userId: "d1", team: "red" }), "audit_events:read")._unsafeUnwrap(),
      { kind: "team", team: "red", userId: "d1" },
    );
    assert.deepEqual(scopeFilter(actor("member", { userId: "m1" }), "audit_events:read")._unsafeUnwrap(), {
      kind: "own",
      userId: "m1",
    });
  });

  it("errors when not granted or team missing", () => {
    assert.ok(scopeFilter(actor("member"), "secrets:read").isErr());
    assert.ok(scopeFilter(actor("team_admin", { team: null }), "audit_events:read").isErr());
  });
});

describe("canAssignRole", () => {
  const cases: [string, OrgRole, string | null, boolean][] = [
    ["owner", "owner", null, true],
    ["full_admin", "owner", null, true],
    ["admin", "owner", null, false],
    ["admin", "admin", null, true],
    ["admin", "team_admin", "blue", true],
    ["admin", "member", null, true],
    ["team_admin", "admin", "red", false],
    ["team_admin", "team_admin", "red", true],
    ["team_admin", "member", "red", true],
    ["team_admin", "member", "blue", false],
    ["delegated_admin", "member", "red", true],
    ["member", "member", null, false],
  ];
  for (const [actorRole, target, team, allowed] of cases) {
    it(`${actorRole} → ${target}${team ? ` (${team})` : ""}: ${allowed ? "allowed" : "denied"}`, () => {
      assert.equal(canAssignRole(actor(actorRole), target, team).isOk(), allowed);
    });
  }

  it("team admin without a team cannot assign", () => {
    assert.ok(canAssignRole(actor("team_admin", { team: null }), "member", null).isErr());
  });
});

describe("effectivePermissions", () => {
  it("lists only granted permissions with scopes", () => {
    const perms = effectivePermissions(actor("member"));
    assert.equal(perms["connections:read"], "own");
    assert.equal(perms["secrets:read"], undefined);
    assert.ok(Object.keys(perms).every((p) => isPermission(p)));
  });
});
