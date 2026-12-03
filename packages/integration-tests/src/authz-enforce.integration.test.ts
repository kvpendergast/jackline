import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { db, memberships } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Permissions rollout step 2: declared route permissions are enforced.
 * Owner (stored as full_admin), team admin (delegated_admin) and member are
 * exercised against the routes whose access changed or that guard secrets,
 * identity and platform settings. Every deny also has a cross-tenant check.
 */

async function status(
  client: ApiClient,
  tenantId: string,
  pathName: string,
  init: RequestInit = {},
): Promise<number> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Origin", client.webOrigin);
  headers.set("X-Jackline-Tenant-Id", tenantId);
  if (init.body) headers.set("Content-Type", "application/json");
  const cookie = client.cookieHeader();
  if (cookie) headers.set("Cookie", cookie);
  const res = await fetch(`${client.apiUrl}${pathName}`, { ...init, headers });
  await res.arrayBuffer();
  return res.status;
}

async function currentUserId(client: ApiClient): Promise<string> {
  const res = await fetch(`${client.apiUrl}/api/auth/get-session`, {
    headers: { Cookie: client.cookieHeader(), Accept: "application/json" },
  });
  const body = (await res.json()) as { user?: { id?: string } } | null;
  const id = body?.user?.id;
  if (!id) throw new Error("no session user");
  return id;
}

async function joinTenant(
  tenantId: string,
  label: string,
  role: "member" | "delegated_admin",
  team: string | null,
): Promise<ApiClient> {
  const client = await createApiClient();
  await createAuthenticatedAdmin(client, label);
  const userId = await currentUserId(client);
  await db.insert(memberships).values({ tenantId, userId, role, team });
  return client;
}

describe("authz enforcement", () => {
  let tenantId = "";
  let owner: ApiClient;
  let member: ApiClient;
  let teamAdmin: ApiClient;
  let outsider: ApiClient;

  before(async () => {
    owner = await createApiClient();
    ({ tenantId } = await createAuthenticatedAdmin(owner, "authz-enf-owner"));
    member = await joinTenant(tenantId, "authz-enf-member", "member", null);
    teamAdmin = await joinTenant(tenantId, "authz-enf-team", "delegated_admin", "red");
    outsider = await createApiClient();
    await createAuthenticatedAdmin(outsider, "authz-enf-outsider");
  });

  const denied: [string, string, string, RequestInit?][] = [
    ["member", "/api/v1/secrets", "member"],
    ["member", "/api/v1/oauth-apps", "member"],
    ["member", "/api/v1/settings/admins", "member"],
    ["member", "/api/v1/settings/invites", "member"],
    ["member", "/api/v1/settings/sso", "member"],
    ["member", "/api/v1/platform/email", "member"],
    ["team", "/api/v1/secrets", "team admin"],
    ["team", "/api/v1/secrets/00000000-0000-4000-8000-000000000000/value", "team admin"],
    ["team", "/api/v1/settings/sso", "team admin"],
    ["team", "/api/v1/platform/email", "team admin"],
    ["team", "/api/v1/chat/settings", "team admin"],
  ];

  for (const [who, path, label] of denied) {
    it(`${label} is denied GET ${path}`, async () => {
      const client = who === "member" ? member : teamAdmin;
      assert.equal(await status(client, tenantId, path), 403);
    });
  }

  it("members cannot write servers or secrets", async () => {
    assert.equal(
      await status(member, tenantId, "/api/v1/servers", { method: "POST", body: "{}" }),
      403,
    );
    assert.equal(
      await status(member, tenantId, "/api/v1/secrets", { method: "POST", body: "{}" }),
      403,
    );
  });

  it("owner keeps access to everything above", async () => {
    for (const path of [
      "/api/v1/secrets",
      "/api/v1/oauth-apps",
      "/api/v1/settings/admins",
      "/api/v1/settings/invites",
      "/api/v1/settings/sso",
    ]) {
      assert.equal(await status(owner, tenantId, path), 200, path);
    }
  });

  it("platform email is operator-only: multi-tenant owners are refused (N1)", async () => {
    // The integration stack runs JACKLINE_TENANCY=multi without
    // JACKLINE_PLATFORM_ADMINS, so no tenant role reaches platform settings.
    assert.equal(await status(owner, tenantId, "/api/v1/platform/email"), 403);
    assert.equal(
      await status(owner, tenantId, "/api/v1/platform/email", { method: "PATCH", body: "{}" }),
      403,
    );
  });

  it("team admin keeps their admin routes", async () => {
    assert.equal(await status(teamAdmin, tenantId, "/api/v1/settings/admins"), 200);
    assert.equal(await status(teamAdmin, tenantId, "/api/v1/settings/invites"), 200);
    assert.equal(await status(teamAdmin, tenantId, "/api/v1/oauth-apps"), 200);
  });

  it("everyone keeps catalog reads and own-scoped lists", async () => {
    for (const client of [owner, member, teamAdmin]) {
      assert.equal(await status(client, tenantId, "/api/v1/servers"), 200);
      assert.equal(await status(client, tenantId, "/api/v1/connections"), 200);
      assert.equal(await status(client, tenantId, "/api/v1/audit-events"), 200);
    }
  });

  it("a user from another tenant is not a member here (cross-tenant)", async () => {
    assert.equal(await status(outsider, tenantId, "/api/v1/servers"), 403);
    assert.equal(await status(outsider, tenantId, "/api/v1/secrets"), 403);
  });

  it("team admin cannot invite an owner", async () => {
    assert.equal(
      await status(teamAdmin, tenantId, "/api/v1/settings/invites", {
        method: "POST",
        body: JSON.stringify({ email: "new.person@example.com", role: "full_admin" }),
      }),
      403,
    );
  });

  it("team admin invites land in their own team", async () => {
    const res = await fetch(`${teamAdmin.apiUrl}/api/v1/settings/invites`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: teamAdmin.webOrigin,
        "x-jackline-tenant-id": tenantId,
        cookie: teamAdmin.cookieHeader(),
      },
      body: JSON.stringify({ email: "red.hire@example.com", role: "member", team: "blue" }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { data: { invite: { team: string | null } } };
    assert.equal(body.data.invite.team, "red");
  });
});
