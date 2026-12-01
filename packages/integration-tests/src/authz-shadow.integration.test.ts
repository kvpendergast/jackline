import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { db, memberships } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Permissions rollout step 1: declared route permissions run in shadow mode.
 * Routes where the new policy is stricter than today's guard (see the
 * "Shadow would-deny" section of apps/api/src/authz-routes.snapshot.txt)
 * must keep today's behaviour, and existing role guards must still deny.
 * Step 4 flips the would-deny expectations below on purpose.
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

describe("authz shadow mode (no behaviour change)", () => {
  let tenantId = "";
  let admin: ApiClient;
  let member: ApiClient;
  let delegated: ApiClient;

  before(async () => {
    admin = await createApiClient();
    ({ tenantId } = await createAuthenticatedAdmin(admin, "authz-shadow-admin"));
    member = await joinTenant(tenantId, "authz-shadow-member", "member", null);
    delegated = await joinTenant(tenantId, "authz-shadow-delegated", "delegated_admin", "team-a");
  });

  it("would-deny routes still answer as before", async () => {
    assert.equal(await status(member, tenantId, "/api/v1/secrets"), 200);
    assert.equal(await status(member, tenantId, "/api/v1/oauth-apps"), 200);
    assert.equal(await status(delegated, tenantId, "/api/v1/secrets"), 200);
  });

  it("existing role guards still deny", async () => {
    assert.equal(
      await status(member, tenantId, "/api/v1/secrets", {
        method: "POST",
        body: JSON.stringify({ name: "x", kind: "api_key", value: "v" }),
      }),
      403,
    );
    assert.equal(await status(member, tenantId, "/api/v1/settings/invites"), 403);
    assert.equal(await status(delegated, tenantId, "/api/v1/settings/sso"), 403);
  });

  it("allowed routes are unaffected for every role", async () => {
    for (const client of [admin, member, delegated]) {
      assert.equal(await status(client, tenantId, "/api/v1/servers"), 200);
      assert.equal(await status(client, tenantId, "/api/v1/connections"), 200);
    }
    assert.equal(await status(admin, tenantId, "/api/v1/settings/sso"), 200);
  });
});
