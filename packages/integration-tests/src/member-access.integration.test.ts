import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { auditEvents, connections, db, memberships } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { startMockUpstreamMcp } from "./helpers/mockUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Member-vs-admin authorization for connections and the audit log.
 *
 * Members may only see and act on their own connections and audit events;
 * connection status (the admin kill switch) is admin-only; tool payloads
 * are not stored on audit rows unless the operator opts in.
 */

type Actor = { client: ApiClient; userId: string };

type RawResult = { status: number; body: unknown };

async function raw(
  client: ApiClient,
  tenantId: string,
  pathName: string,
  init: RequestInit = {},
): Promise<RawResult> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Origin", client.webOrigin);
  headers.set("X-Jackline-Tenant-Id", tenantId);
  if (init.body) headers.set("Content-Type", "application/json");
  const cookie = client.cookieHeader();
  if (cookie) headers.set("Cookie", cookie);
  const res = await fetch(`${client.apiUrl}${pathName}`, { ...init, headers });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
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

/** Signs up a separate user, then adds them to `tenantId` with `role`. */
async function joinTenant(
  tenantId: string,
  label: string,
  role: "member" | "team_admin",
  team: string | null = null,
): Promise<Actor> {
  const client = await createApiClient();
  await createAuthenticatedAdmin(client, label);
  const userId = await currentUserId(client);
  await db.insert(memberships).values({ tenantId, userId, role, team });
  return { client, userId };
}

async function connectionRow(id: string) {
  const [row] = await db.select().from(connections).where(eq(connections.id, id));
  return row;
}

type AuditItem = {
  id: string;
  userId: string | null;
  requestArgs: unknown;
  responseBody: unknown;
};

describe("member access: connections and audit log", () => {
  let tenantId = "";
  let admin: Actor;
  let alice: Actor;
  let bob: Actor;
  let carol: Actor;
  let teamAdmin: Actor;
  let aliceConnectionId = "";
  let bobConnectionId = "";
  let carolConnectionId = "";
  const seeded: Record<"alice" | "bob" | "carol", string> = {
    alice: "",
    bob: "",
    carol: "",
  };
  let stopMock: (() => Promise<void>) | undefined;

  before(async () => {
    const adminClient = await createApiClient();
    ({ tenantId } = await createAuthenticatedAdmin(adminClient, "member-access-admin"));
    admin = { client: adminClient, userId: await currentUserId(adminClient) };
    alice = await joinTenant(tenantId, "member-access-alice", "member", "red");
    bob = await joinTenant(tenantId, "member-access-bob", "member", "blue");
    carol = await joinTenant(tenantId, "member-access-carol", "member", "red");
    teamAdmin = await joinTenant(tenantId, "member-access-red-admin", "team_admin", "red");

    const mcpClient = await admin.client.api<{ id: string }>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ name: `member-access-${Date.now()}`, kind: "interactive", apiRole: "member" }),
    });

    const own = async (actor: Actor) =>
      (
        await actor.client.api<{ id: string }>("/api/v1/connections", {
          method: "POST",
          tenantId,
          body: JSON.stringify({ clientId: mcpClient.data.id, userId: actor.userId }),
        })
      ).data.id;
    aliceConnectionId = await own(alice);
    bobConnectionId = await own(bob);
    carolConnectionId = await own(carol);

    const seed = async (userId: string, connectionId: string) => {
      const [row] = await db
        .insert(auditEvents)
        .values({
          tenantId,
          connectionId,
          userId,
          toolName: "seeded__tool",
          outcome: "allow",
          requestId: randomUUID(),
          latencyMs: 1,
          requestArgs: { note: `private input of ${userId}` },
          responseBody: { note: `private output of ${userId}` },
        })
        .returning({ id: auditEvents.id });
      return row!.id;
    };
    seeded.alice = await seed(alice.userId, aliceConnectionId);
    seeded.bob = await seed(bob.userId, bobConnectionId);
    seeded.carol = await seed(carol.userId, carolConnectionId);
  });

  after(async () => {
    if (stopMock) await stopMock();
  });

  describe("connections", () => {
    it("member cannot read another member's connection, tools or upstream status", async () => {
      for (const suffix of ["", "/effective-tools", "/upstream-credentials"]) {
        const res = await raw(alice.client, tenantId, `/api/v1/connections/${bobConnectionId}${suffix}`);
        assert.equal(res.status, 404, `GET ${suffix || "/"} should be 404, got ${res.status}`);
      }
    });

    it("member cannot change or delete another member's connection", async () => {
      const patch = await raw(alice.client, tenantId, `/api/v1/connections/${bobConnectionId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "disabled" }),
      });
      assert.ok([403, 404].includes(patch.status), `PATCH got ${patch.status}`);

      const del = await raw(alice.client, tenantId, `/api/v1/connections/${bobConnectionId}`, {
        method: "DELETE",
      });
      assert.equal(del.status, 404);

      const row = await connectionRow(bobConnectionId);
      assert.ok(row, "bob's connection must still exist");
      assert.equal(row.status, "active");
    });

    it("member can read their own connection", async () => {
      for (const suffix of ["", "/effective-tools", "/upstream-credentials"]) {
        const res = await raw(alice.client, tenantId, `/api/v1/connections/${aliceConnectionId}${suffix}`);
        assert.equal(res.status, 200, `GET own ${suffix || "/"}: ${JSON.stringify(res.body)}`);
      }
    });

    it("member list only returns their own connections", async () => {
      const page = await alice.client.api<{ items: { id: string; userId: string }[] }>(
        `/api/v1/connections?limit=100&userId=${bob.userId}`,
        { tenantId },
      );
      assert.ok(page.data.items.length > 0);
      assert.ok(page.data.items.every((c) => c.userId === alice.userId));
    });

    it("member cannot change status, even on their own connection", async () => {
      await admin.client.api(`/api/v1/connections/${aliceConnectionId}`, {
        method: "PATCH",
        tenantId,
        body: JSON.stringify({ status: "quarantined" }),
      });

      const reenable = await raw(alice.client, tenantId, `/api/v1/connections/${aliceConnectionId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "active" }),
      });
      assert.equal(reenable.status, 403);
      assert.equal((await connectionRow(aliceConnectionId))?.status, "quarantined");
    });

    it("member cannot delete their own connection while an admin has paused it", async () => {
      const del = await raw(alice.client, tenantId, `/api/v1/connections/${aliceConnectionId}`, {
        method: "DELETE",
      });
      assert.equal(del.status, 403);
      const row = await connectionRow(aliceConnectionId);
      assert.ok(row, "paused connection must not be deleted by its member");
      assert.equal(row.status, "quarantined");
    });

    it("delegated admin is limited to their team", async () => {
      const inTeam = await raw(teamAdmin.client, tenantId, `/api/v1/connections/${carolConnectionId}`);
      assert.equal(inTeam.status, 200);
      const outOfTeam = await raw(teamAdmin.client, tenantId, `/api/v1/connections/${bobConnectionId}`);
      assert.equal(outOfTeam.status, 403);
    });

    it("full admin can read, change status and delete any connection", async () => {
      for (const suffix of ["", "/effective-tools", "/upstream-credentials"]) {
        const res = await raw(admin.client, tenantId, `/api/v1/connections/${bobConnectionId}${suffix}`);
        assert.equal(res.status, 200, `admin GET ${suffix || "/"}`);
      }

      await admin.client.api(`/api/v1/connections/${aliceConnectionId}`, {
        method: "PATCH",
        tenantId,
        body: JSON.stringify({ status: "active" }),
      });
      assert.equal((await connectionRow(aliceConnectionId))?.status, "active");

      const del = await raw(admin.client, tenantId, `/api/v1/connections/${carolConnectionId}`, {
        method: "DELETE",
      });
      assert.equal(del.status, 200);
      assert.equal(await connectionRow(carolConnectionId), undefined);
    });

    it("member can delete their own active connection", async () => {
      const del = await raw(bob.client, tenantId, `/api/v1/connections/${bobConnectionId}`, {
        method: "DELETE",
      });
      assert.equal(del.status, 200);
      assert.equal(await connectionRow(bobConnectionId), undefined);
    });
  });

  describe("audit log", () => {
    it("member list returns only their own events, without payloads", async () => {
      const page = await alice.client.api<{ items: AuditItem[] }>(
        `/api/v1/audit-events?limit=100&userId=${bob.userId}`,
        { tenantId },
      );
      assert.equal(page.data.items.length, 0, "userId filter must not widen a member's scope");

      const own = await alice.client.api<{ items: AuditItem[] }>(
        "/api/v1/audit-events?limit=100",
        { tenantId },
      );
      const ids = own.data.items.map((e) => e.id);
      assert.ok(ids.includes(seeded.alice));
      assert.ok(!ids.includes(seeded.bob));
      assert.ok(!ids.includes(seeded.carol));
      assert.ok(own.data.items.every((e) => e.userId === alice.userId));
      assert.ok(own.data.items.every((e) => e.requestArgs === null && e.responseBody === null));
    });

    it("member cannot fetch another member's event by id", async () => {
      const other = await raw(alice.client, tenantId, `/api/v1/audit-events/${seeded.bob}`);
      assert.equal(other.status, 404);
      const mine = await raw(alice.client, tenantId, `/api/v1/audit-events/${seeded.alice}`);
      assert.equal(mine.status, 200);
    });

    it("delegated admin sees their team's events", async () => {
      const page = await teamAdmin.client.api<{ items: AuditItem[] }>(
        "/api/v1/audit-events?limit=100",
        { tenantId },
      );
      const ids = page.data.items.map((e) => e.id);
      assert.ok(ids.includes(seeded.alice));
      assert.ok(ids.includes(seeded.carol));
      assert.ok(!ids.includes(seeded.bob));
      // Payloads need audit_events:read_payload (owner/admin), not team admin.
      assert.ok(
        page.data.items.every((e) => e.requestArgs === null && e.responseBody === null),
      );
      const other = await raw(teamAdmin.client, tenantId, `/api/v1/audit-events/${seeded.bob}`);
      assert.equal(other.status, 404);
    });

    it("full admin sees every event in the tenant, including stored payloads", async () => {
      const page = await admin.client.api<{ items: AuditItem[] }>(
        "/api/v1/audit-events?limit=100",
        { tenantId },
      );
      const byId = new Map(page.data.items.map((e) => [e.id, e]));
      for (const id of Object.values(seeded)) assert.ok(byId.has(id));
      assert.deepEqual(byId.get(seeded.bob)?.requestArgs, {
        note: `private input of ${bob.userId}`,
      });
    });

    it("gateway tool calls store metadata, not arguments or results, by default", async () => {
      const mock = await startMockUpstreamMcp("echo");
      stopMock = mock.stop;
      const access = await provisionInteractiveMcpAccess(admin.client, tenantId, "member-access", {
        baseUrl: mock.baseUrl,
        toolName: "echo",
        inputSchema: { type: "object", properties: { message: { type: "string" } } },
      });

      const marker = `confidential-${randomUUID()}`;
      const res = await admin.client.gatewayMcp(access.gatewayToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: access.mcpToolName, arguments: { message: marker } },
      });
      const text = await res.text();
      assert.equal(res.ok, true, text);
      assert.ok(text.includes(marker), "upstream should echo the argument");

      const rows = await db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.tenantId, tenantId),
            eq(auditEvents.connectionId, access.connectionId),
          ),
        );
      const row = rows.find((r) => r.outcome === "allow");
      assert.ok(row, "expected an allow audit row");
      assert.equal(row.toolName, access.mcpToolName);
      assert.equal(row.requestArgs, null);
      assert.ok(!JSON.stringify(row.responseBody).includes(marker));
      const body = row.responseBody as Record<string, unknown>;
      assert.equal(body["payloadCaptured"], false);
      assert.equal(typeof body["argsBytes"], "number");
      assert.equal(typeof body["resultBytes"], "number");
    });
  });
});
