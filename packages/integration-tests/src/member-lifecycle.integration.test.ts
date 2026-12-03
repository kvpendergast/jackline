import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { and, eq, ne } from "drizzle-orm";
import {
  auditEvents,
  connections,
  db,
  memberships,
  secrets,
  session,
} from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Rollout step 3: change a member's role / remove a member (H3 offboarding),
 * through `canAssignRole`, with last-owner and self-lockout guards.
 */

type Person = { client: ApiClient; userId: string; membershipId: string };
type Role = "full_admin" | "delegated_admin" | "member";

async function currentUserId(client: ApiClient): Promise<string> {
  const res = await fetch(`${client.apiUrl}/api/auth/get-session`, {
    headers: { Cookie: client.cookieHeader(), Accept: "application/json" },
  });
  const body = (await res.json()) as { user?: { id?: string } } | null;
  const id = body?.user?.id;
  if (!id) throw new Error("no session user");
  return id;
}

async function call(
  client: ApiClient,
  tenantId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> | null; message: string }> {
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
  return { status: res.status, data: json?.data ?? null, message: json?.error?.message ?? "" };
}

async function join(
  tenantId: string,
  label: string,
  role: Role,
  team: string | null,
): Promise<Person> {
  const client = await createApiClient();
  await createAuthenticatedAdmin(client, label);
  const userId = await currentUserId(client);
  const [row] = await db
    .insert(memberships)
    .values({ tenantId, userId, role, team })
    .returning();
  if (!row) throw new Error("membership insert failed");
  return { client, userId, membershipId: row.id };
}

const patchRole = (who: Person, tenantId: string, target: Person, body: object) =>
  call(who.client, tenantId, "PATCH", `/api/v1/settings/members/${target.membershipId}`, body);
const del = (who: Person, tenantId: string, target: Person) =>
  call(who.client, tenantId, "DELETE", `/api/v1/settings/members/${target.membershipId}`);

async function roleOf(target: Person): Promise<{ role: string; team: string | null } | undefined> {
  const [row] = await db
    .select({ role: memberships.role, team: memberships.team })
    .from(memberships)
    .where(eq(memberships.id, target.membershipId));
  return row;
}

describe("member lifecycle", () => {
  let tenantId = "";
  let owner: Person;
  let owner2: Person;
  let redAdmin: Person;
  let blueAdmin: Person;
  let redMember: Person;
  let blueMember: Person;
  let plain: Person;
  let outsider: ApiClient;

  before(async () => {
    const ownerClient = await createApiClient();
    ({ tenantId } = await createAuthenticatedAdmin(ownerClient, "lifecycle-owner"));
    const ownerUserId = await currentUserId(ownerClient);
    const [ownerRow] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, ownerUserId)));
    owner = { client: ownerClient, userId: ownerUserId, membershipId: ownerRow!.id };
    owner2 = await join(tenantId, "lifecycle-owner2", "full_admin", null);
    redAdmin = await join(tenantId, "lifecycle-red-admin", "delegated_admin", "red");
    blueAdmin = await join(tenantId, "lifecycle-blue-admin", "delegated_admin", "blue");
    redMember = await join(tenantId, "lifecycle-red-member", "member", "red");
    blueMember = await join(tenantId, "lifecycle-blue-member", "member", "blue");
    plain = await join(tenantId, "lifecycle-plain", "member", null);
    outsider = await createApiClient();
    await createAuthenticatedAdmin(outsider, "lifecycle-outsider");
  });

  describe("role changes", () => {
    it("members cannot change roles", async () => {
      assert.equal((await patchRole(plain, tenantId, redMember, { role: "member" })).status, 403);
      assert.equal((await del(plain, tenantId, redMember)).status, 403);
    });

    it("cannot change your own role", async () => {
      const res = await patchRole(owner, tenantId, owner, { role: "member" });
      assert.equal(res.status, 400);
      assert.equal((await roleOf(owner))?.role, "full_admin");
    });

    it("team admin promotes a member of their team to team admin, never above", async () => {
      const ok = await patchRole(redAdmin, tenantId, redMember, { role: "delegated_admin" });
      assert.equal(ok.status, 200);
      assert.deepEqual(await roleOf(redMember), { role: "delegated_admin", team: "red" });

      const toOwner = await patchRole(redAdmin, tenantId, redMember, { role: "full_admin" });
      assert.equal(toOwner.status, 403);
      assert.equal((await roleOf(redMember))?.role, "delegated_admin");

      const demote = await patchRole(redAdmin, tenantId, redMember, { role: "member" });
      assert.equal(demote.status, 200);
    });

    it("team admin cannot move a member to another team or act on other teams", async () => {
      assert.equal(
        (await patchRole(redAdmin, tenantId, redMember, { role: "member", team: "blue" })).status,
        403,
      );
      const other = await patchRole(redAdmin, tenantId, blueMember, { role: "delegated_admin" });
      assert.equal(other.status, 404);
      assert.equal((await roleOf(blueMember))?.role, "member");
      assert.equal((await patchRole(redAdmin, tenantId, plain, { role: "member" })).status, 404);
    });

    it("team admin cannot touch owners or grant owner to themselves", async () => {
      assert.equal((await patchRole(redAdmin, tenantId, owner, { role: "member" })).status, 404);
      assert.equal((await roleOf(owner))?.role, "full_admin");
    });

    it("team admin role requires a team", async () => {
      const res = await patchRole(owner, tenantId, plain, { role: "delegated_admin" });
      assert.equal(res.status, 400);
    });

    it("owner changes roles and teams; audit entry is written", async () => {
      const res = await patchRole(owner, tenantId, plain, { role: "delegated_admin", team: "green" });
      assert.equal(res.status, 200);
      assert.deepEqual(await roleOf(plain), { role: "delegated_admin", team: "green" });
      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.toolName, "members.update_role")));
      const row = rows.find((r) => r.userId === plain.userId);
      assert.ok(row);
      assert.equal(row.outcome, "allow");
      assert.ok(row.reason?.startsWith(`by ${owner.userId}:`));
      const back = await patchRole(owner, tenantId, plain, { role: "member", team: null });
      assert.equal(back.status, 200);
    });

    it("an owner can demote another owner, but the last owner is protected", async () => {
      assert.equal((await patchRole(owner, tenantId, owner2, { role: "member" })).status, 200);
      // owner2 is now a member; owner is the only owner and cannot demote themselves.
      assert.equal((await patchRole(owner, tenantId, owner, { role: "member" })).status, 400);
      assert.equal((await patchRole(owner, tenantId, owner2, { role: "full_admin" })).status, 200);
    });

    it("cross-tenant: an outsider cannot reach these routes", async () => {
      const res = await call(
        outsider,
        tenantId,
        "PATCH",
        `/api/v1/settings/members/${redMember.membershipId}`,
        { role: "member" },
      );
      assert.equal(res.status, 403);
    });

    it("unknown membership is 404", async () => {
      const res = await call(
        owner.client,
        tenantId,
        "PATCH",
        "/api/v1/settings/members/00000000-0000-4000-8000-000000000000",
        { role: "member" },
      );
      assert.equal(res.status, 404);
    });
  });

  describe("removal", () => {
    it("cannot remove yourself", async () => {
      assert.equal((await del(owner, tenantId, owner)).status, 400);
      assert.ok(await roleOf(owner));
    });

    it("team admin removes only members of their own team", async () => {
      assert.equal((await del(redAdmin, tenantId, blueMember)).status, 404);
      assert.equal((await del(redAdmin, tenantId, blueAdmin)).status, 404);
      assert.ok(await roleOf(blueMember));
      const peer = await join(tenantId, "lifecycle-red-peer", "delegated_admin", "red");
      assert.equal((await del(redAdmin, tenantId, peer)).status, 403);
      assert.ok(await roleOf(peer));
      assert.equal((await del(redAdmin, tenantId, redMember)).status, 200);
      assert.equal(await roleOf(redMember), undefined);
    });

    it("removing a member disables their connections, revokes tokens and blocks tenant access", async () => {
      const victim = await join(tenantId, "lifecycle-victim", "member", "blue");
      const mcpClient = await owner.client.api<{ id: string }>("/api/v1/clients", {
        method: "POST",
        tenantId,
        body: JSON.stringify({ name: `lifecycle-${Date.now()}`, kind: "interactive" }),
      });
      const connection = await victim.client.api<{ id: string }>("/api/v1/connections", {
        method: "POST",
        tenantId,
        body: JSON.stringify({ clientId: mcpClient.data.id, userId: victim.userId }),
      });
      await victim.client.api(`/api/v1/connections/${connection.data.id}/credentials`, {
        method: "POST",
        tenantId,
        body: "{}",
      });
      const tokensBefore = await db
        .select({ id: secrets.id })
        .from(secrets)
        .where(eq(secrets.connectionId, connection.data.id));
      assert.equal(tokensBefore.length, 1);

      const res = await del(blueAdmin, tenantId, victim);
      assert.equal(res.status, 200);
      assert.equal(res.data?.["connectionsDisabled"], 1);
      assert.equal(res.data?.["gatewayTokensRevoked"], 1);
      // The victim still belongs to the tenant they signed up with.
      assert.equal(res.data?.["sessionsEnded"], false);

      const [conn] = await db.select().from(connections).where(eq(connections.id, connection.data.id));
      assert.equal(conn?.status, "disabled");
      const tokensAfter = await db
        .select({ id: secrets.id })
        .from(secrets)
        .where(eq(secrets.connectionId, connection.data.id));
      assert.equal(tokensAfter.length, 0);

      const after = await call(victim.client, tenantId, "GET", "/api/v1/connections");
      assert.equal(after.status, 403);

      const audit = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.toolName, "members.remove")));
      const row = audit.find((r) => r.userId === victim.userId);
      assert.ok(row);
      assert.ok(row.reason?.includes("1 connections disabled"));
    });

    it("ends sessions when the removed user has no other membership", async () => {
      const lone = await join(tenantId, "lifecycle-lone", "member", null);
      await db
        .delete(memberships)
        .where(and(eq(memberships.userId, lone.userId), ne(memberships.id, lone.membershipId)));
      const before = await db.select().from(session).where(eq(session.userId, lone.userId));
      assert.ok(before.length > 0);
      const res = await del(owner, tenantId, lone);
      assert.equal(res.status, 200);
      assert.equal(res.data?.["sessionsEnded"], true);
      const after = await db.select().from(session).where(eq(session.userId, lone.userId));
      assert.equal(after.length, 0);
    });

    it("an owner can remove another owner but never the last one", async () => {
      assert.equal((await del(owner, tenantId, owner2)).status, 200);
      const sole = await del(owner, tenantId, owner);
      assert.equal(sole.status, 400);
      // Last-owner guard also holds when another admin-level user tries.
      const late = await join(tenantId, "lifecycle-late-owner", "full_admin", null);
      assert.equal((await del(late, tenantId, owner)).status, 200);
      assert.equal((await del(late, tenantId, late)).status, 400);
    });
  });
});
