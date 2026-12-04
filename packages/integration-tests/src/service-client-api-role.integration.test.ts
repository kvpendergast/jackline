import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { db, memberships } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * N2 / scan of #179: creating a service client without an explicit apiRole
 * must not inherit owner powers. apiRole is required on create; minting
 * re-checks canAssignRole so an admin cannot escalate or mint an
 * already-over-privileged client.
 */

type PublicClient = { id: string; apiRole: string; apiTeam: string | null };
type Minted = {
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  apiRole: string;
};

async function currentUserId(client: ApiClient): Promise<string> {
  const res = await fetch(`${client.apiUrl}/api/auth/get-session`, {
    headers: { Cookie: client.cookieHeader(), Accept: "application/json" },
  });
  const body = (await res.json()) as { user?: { id?: string } } | null;
  const id = body?.user?.id;
  if (!id) throw new Error("no session user");
  return id;
}

async function addMember(
  tenantId: string,
  label: string,
  role: "admin" | "team_admin" | "member",
  team: string | null = null,
): Promise<ApiClient> {
  const client = await createApiClient();
  await createAuthenticatedAdmin(client, label);
  const userId = await currentUserId(client);
  await db.insert(memberships).values({ tenantId, userId, role, team });
  return client;
}

async function raw(
  client: ApiClient,
  tenantId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; message: string; data: Record<string, unknown> | null }> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Origin: client.webOrigin,
    "X-Jackline-Tenant-Id": tenantId,
    Cookie: client.cookieHeader(),
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${client.apiUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as {
    data?: Record<string, unknown>;
    error?: { message?: string };
  } | null;
  return {
    status: res.status,
    message: json?.error?.message ?? "",
    data: json?.data ?? null,
  };
}

async function exchange(
  tokenUrl: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  const json = (await res.json()) as { access_token?: string };
  assert.equal(res.ok, true, "token exchange should succeed");
  assert.ok(json.access_token);
  return json.access_token;
}

async function mePermissions(apiUrl: string, webOrigin: string, token: string) {
  const res = await fetch(`${apiUrl}/api/v1/me`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      Origin: webOrigin,
    },
  });
  const json = (await res.json()) as {
    success?: boolean;
    data?: {
      memberships: { role: string; permissions: Record<string, string> }[];
      current?: { role: string };
    };
  };
  assert.equal(res.ok, true, "GET /me with the minted token");
  const membership = json.data?.memberships[0];
  assert.ok(membership);
  return {
    role: json.data?.current?.role ?? membership.role,
    permissions: membership.permissions,
  };
}

describe("service client apiRole (N2)", () => {
  it("rejects create when apiRole is omitted", async () => {
    const owner = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(owner, "n2-omit-owner");
    const res = await raw(owner, tenantId, "POST", "/api/v1/clients", {
      name: `n2-omit-${Date.now()}`,
      kind: "service",
    });
    assert.equal(res.status, 400);
  });

  it("an admin cannot get owner powers by creating and minting a service client", async () => {
    const owner = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(owner, "n2-esc-owner");
    const admin = await addMember(tenantId, "n2-esc-admin", "admin");

    const created = await admin.api<PublicClient>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: `n2-esc-${Date.now()}`,
        kind: "service",
        apiRole: "member",
      }),
    });
    assert.equal(created.data.apiRole, "member");

    const minted = await admin.api<Minted>(
      `/api/v1/clients/${created.data.id}/credentials`,
      { method: "POST", tenantId, body: "{}" },
    );
    assert.equal(minted.data.apiRole, "member");

    const token = await exchange(
      minted.data.tokenUrl,
      minted.data.clientId,
      minted.data.clientSecret,
    );
    const me = await mePermissions(admin.apiUrl, admin.webOrigin, token);
    assert.equal(me.role, "member");
    assert.equal(me.permissions["secrets:reveal"], undefined);
    assert.equal(me.permissions["sso:manage"], undefined);
    assert.equal(me.permissions["scim:manage"], undefined);

    const createOwner = await raw(admin, tenantId, "POST", "/api/v1/clients", {
      name: `n2-esc-owner-${Date.now()}`,
      kind: "service",
      apiRole: "owner",
    });
    assert.equal(createOwner.status, 403);

    const escalate = await raw(
      admin,
      tenantId,
      "POST",
      `/api/v1/clients/${created.data.id}/credentials`,
      { apiRole: "owner" },
    );
    assert.equal(escalate.status, 403);
  });

  it("minting re-checks canAssignRole so an admin cannot mint an existing owner client", async () => {
    const owner = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(owner, "n2-exist-owner");
    const admin = await addMember(tenantId, "n2-exist-admin", "admin");

    const created = await owner.api<PublicClient>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: `n2-exist-${Date.now()}`,
        kind: "service",
        apiRole: "owner",
      }),
    });
    assert.equal(created.data.apiRole, "owner");

    const mint = await raw(
      admin,
      tenantId,
      "POST",
      `/api/v1/clients/${created.data.id}/credentials`,
      {},
    );
    assert.equal(mint.status, 403);
    assert.match(mint.message, /role|owner|assign|grant/i);
  });

  it("an owner can explicitly grant owner and mint", async () => {
    const owner = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(owner, "n2-grant-owner");
    const created = await owner.api<PublicClient>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: `n2-grant-${Date.now()}`,
        kind: "service",
        apiRole: "owner",
      }),
    });
    assert.equal(created.data.apiRole, "owner");
    const minted = await owner.api<Minted>(
      `/api/v1/clients/${created.data.id}/credentials`,
      { method: "POST", tenantId, body: JSON.stringify({ apiRole: "owner" }) },
    );
    assert.equal(minted.data.apiRole, "owner");
    const token = await exchange(
      minted.data.tokenUrl,
      minted.data.clientId,
      minted.data.clientSecret,
    );
    const me = await mePermissions(owner.apiUrl, owner.webOrigin, token);
    assert.equal(me.role, "owner");
    assert.equal(me.permissions["secrets:reveal"], "tenant");
  });
});
