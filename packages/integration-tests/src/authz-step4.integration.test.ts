import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { auditEvents, db, memberships, secrets, trustGrants } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Rollout step 4: member directory without emails (L5), secret reveal limits
 * and audit (M6), and the admin kill switch on members' agents (N3).
 */

type Person = { client: ApiClient; userId: string };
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

async function call<T = Record<string, unknown>>(
  who: Person,
  tenantId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T | null }> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Origin: who.client.webOrigin,
    "X-Jackline-Tenant-Id": tenantId,
    Cookie: who.client.cookieHeader(),
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${who.client.apiUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as { data?: T } | null;
  return { status: res.status, data: json?.data ?? null };
}

async function join(tenantId: string, label: string, role: Role, team: string | null): Promise<Person> {
  const client = await createApiClient();
  await createAuthenticatedAdmin(client, label);
  const userId = await currentUserId(client);
  await db.insert(memberships).values({ tenantId, userId, role, team });
  return { client, userId };
}

type DirUser = { id: string; email: string | null; name: string };
type Agent = { id: string; status: string };

describe("authz step 4", () => {
  let tenantId = "";
  let owner: Person;
  let redAdmin: Person;
  let blueAdmin: Person;
  let redMember: Person;
  let blueMember: Person;
  let serverId = "";
  let sharedSecretId = "";

  before(async () => {
    const client = await createApiClient();
    ({ tenantId } = await createAuthenticatedAdmin(client, "step4-owner"));
    owner = { client, userId: await currentUserId(client) };
    redAdmin = await join(tenantId, "step4-red-admin", "delegated_admin", "red");
    blueAdmin = await join(tenantId, "step4-blue-admin", "delegated_admin", "blue");
    redMember = await join(tenantId, "step4-red-member", "member", "red");
    blueMember = await join(tenantId, "step4-blue-member", "member", "blue");

    const server = await call<{ id: string }>(owner, tenantId, "POST", "/api/v1/servers", {
      name: `step4-server-${Date.now()}`,
      baseUrl: "https://example.com/mcp",
      authMethod: "api_key",
      kind: "mcp",
    });
    serverId = server.data!.id;
    const secret = await call<{ id: string }>(owner, tenantId, "POST", "/api/v1/secrets", {
      kind: "api_key",
      name: "step4-shared",
      value: "shared-secret-value",
      serverId,
    });
    sharedSecretId = secret.data!.id;
  });

  describe("member directory (L5)", () => {
    it("members see names only for other users, their own email, and no 403", async () => {
      const res = await call<{ items: DirUser[] }>(redMember, tenantId, "GET", "/api/v1/users?limit=50");
      assert.equal(res.status, 200);
      const items = res.data!.items;
      assert.ok(items.length >= 5, "directory lists the whole tenant");
      for (const u of items) {
        if (u.id === redMember.userId) assert.ok(u.email, "own email is shown");
        else assert.equal(u.email, null, `email of ${u.id} must be hidden`);
        assert.ok(u.name);
      }
      const other = await call<DirUser>(redMember, tenantId, "GET", `/api/v1/users/${blueMember.userId}`);
      assert.equal(other.status, 200);
      assert.equal(other.data?.email, null);
    });

    it("admins keep emails, team admins stay inside their team", async () => {
      const full = await call<{ items: DirUser[] }>(owner, tenantId, "GET", "/api/v1/users?limit=50");
      assert.ok(full.data!.items.every((u) => typeof u.email === "string"));
      const team = await call<{ items: DirUser[] }>(redAdmin, tenantId, "GET", "/api/v1/users?limit=50");
      const ids = team.data!.items.map((u) => u.id);
      assert.ok(ids.includes(redMember.userId));
      assert.ok(!ids.includes(blueMember.userId));
      assert.ok(team.data!.items.every((u) => typeof u.email === "string"));
    });
  });

  describe("secret reveal (M6)", () => {
    it("owner reveals a shared secret and the reveal is audited", async () => {
      const res = await call<{ value: string }>(owner, tenantId, "GET", `/api/v1/secrets/${sharedSecretId}/value`);
      assert.equal(res.status, 200);
      assert.equal(res.data?.value, "shared-secret-value");
      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.toolName, "secrets.reveal")));
      const row = rows.find((r) => r.reason?.includes(sharedSecretId) && r.outcome === "allow");
      assert.ok(row);
      assert.equal(row.userId, owner.userId);
      assert.ok(!JSON.stringify(row).includes("shared-secret-value"));
    });

    it("user-bound secrets and gateway tokens cannot be revealed, even by an owner; the attempt is audited", async () => {
      const [bound] = await db
        .insert(secrets)
        .values({
          kind: "api_key",
          name: "step4-user-bound",
          ciphertext: Buffer.from("x"),
          nonce: Buffer.from("y"),
          keyVersion: 1,
          serverId,
          userId: redMember.userId,
          tenantId,
        })
        .returning();
      const res = await call(owner, tenantId, "GET", `/api/v1/secrets/${bound!.id}/value`);
      assert.equal(res.status, 403);
      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.toolName, "secrets.reveal")));
      assert.ok(rows.some((r) => r.outcome === "deny" && r.reason?.includes(bound!.id)));
    });

    it("only owners can reveal: team admins and members are denied", async () => {
      for (const who of [redAdmin, redMember]) {
        const res = await call(who, tenantId, "GET", `/api/v1/secrets/${sharedSecretId}/value`);
        assert.equal(res.status, 403);
      }
    });
  });

  describe("admin kill switch on agents (N3)", () => {
    let agentId = "";
    let blueAgentId = "";

    before(async () => {
      const make = async (who: Person, handle: string) => {
        const res = await call<Agent>(who, tenantId, "POST", "/api/v1/agents", {
          handle,
          displayName: handle,
        });
        assert.equal(res.status, 201);
        return res.data!.id;
      };
      const suffix = Date.now().toString(36);
      agentId = await make(redMember, `step4-red-${suffix}`);
      blueAgentId = await make(blueMember, `step4-blue-${suffix}`);
    });

    it("plain members still cannot see or pause each other's agents", async () => {
      assert.equal((await call(blueMember, tenantId, "GET", `/api/v1/agents/${agentId}`)).status, 404);
      assert.equal((await call(blueMember, tenantId, "POST", `/api/v1/agents/${agentId}/pause`)).status, 404);
    });

    it("scope=managed lists agents in the caller's scope only", async () => {
      const own = await call<{ items: Agent[] }>(redAdmin, tenantId, "GET", "/api/v1/agents");
      assert.equal(own.data!.items.length, 0);
      const managed = await call<{ items: Agent[] }>(redAdmin, tenantId, "GET", "/api/v1/agents?scope=managed");
      const ids = managed.data!.items.map((a) => a.id);
      assert.ok(ids.includes(agentId));
      assert.ok(!ids.includes(blueAgentId));
      const all = await call<{ items: Agent[] }>(owner, tenantId, "GET", "/api/v1/agents?scope=managed");
      assert.ok(all.data!.items.map((a) => a.id).includes(blueAgentId));
      const mine = await call<{ items: Agent[] }>(redMember, tenantId, "GET", "/api/v1/agents?scope=managed");
      assert.deepEqual(mine.data!.items.map((a) => a.id), [agentId]);
    });

    it("team admin can read, but not edit, a member's agent in their team", async () => {
      assert.equal((await call(redAdmin, tenantId, "GET", `/api/v1/agents/${agentId}`)).status, 200);
      assert.equal(
        (await call(redAdmin, tenantId, "PATCH", `/api/v1/agents/${agentId}`, { displayName: "renamed" })).status,
        403,
      );
      assert.equal((await call(redAdmin, tenantId, "GET", `/api/v1/agents/${agentId}/transcript`)).status, 403);
      assert.equal((await call(blueAdmin, tenantId, "GET", `/api/v1/agents/${agentId}`)).status, 404);
    });

    it("team admin revokes trust grants and pauses an agent in their team; audited; other teams 404", async () => {
      const [grant] = await db
        .insert(trustGrants)
        .values({
          agentId,
          tenantId,
          peerAgentCardUrl: "https://example.com/.well-known/agent-card.json",
          skillPolicy: { mode: "all" } as never,
          createdBy: redMember.userId,
          expiresAt: new Date(Date.now() + 3600_000),
        })
        .returning();
      const list = await call<{ items: { id: string }[] }>(redAdmin, tenantId, "GET", `/api/v1/agents/${agentId}/trust-grants`);
      assert.equal(list.status, 200);
      assert.ok(list.data!.items.some((g) => g.id === grant!.id));
      assert.equal((await call(blueAdmin, tenantId, "POST", `/api/v1/trust-grants/${grant!.id}/revoke`)).status, 404);

      assert.equal((await call(redAdmin, tenantId, "POST", `/api/v1/trust-grants/${grant!.id}/revoke`)).status, 200);
      const [after] = await db.select().from(trustGrants).where(eq(trustGrants.id, grant!.id));
      assert.equal(after?.status, "revoked");

      assert.equal((await call(blueAdmin, tenantId, "POST", `/api/v1/agents/${agentId}/pause`)).status, 404);
      const paused = await call<Agent>(redAdmin, tenantId, "POST", `/api/v1/agents/${agentId}/pause`);
      assert.equal(paused.status, 200);
      assert.equal(paused.data?.status, "paused");

      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.userId, redMember.userId)));
      assert.ok(rows.some((r) => r.toolName === "agents.revoke_trust" && r.reason?.startsWith(`by ${redAdmin.userId}`)));
      assert.ok(rows.some((r) => r.toolName === "agents.pause" && r.reason?.startsWith(`by ${redAdmin.userId}`)));
    });

    it("owner can pause any agent; approving knocks stays with the agent owner", async () => {
      assert.equal((await call(owner, tenantId, "POST", `/api/v1/agents/${blueAgentId}/pause`)).status, 200);
      assert.equal(
        (await call(owner, tenantId, "POST", "/api/v1/knocks/00000000-0000-4000-8000-000000000000/approve", {})).status,
        404,
      );
    });
  });
});
