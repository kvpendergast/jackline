import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { clients, db, invites, memberships, ssoConfigs, user } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Rollout step 5: the data half of `0024_owner_role.sql` run against rows that
 * still hold the legacy role names, plus the `/me` permissions list and the
 * deprecated-spelling inputs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(
  resolve(here, "../../db/drizzle/0024_owner_role.sql"),
  "utf8",
);
// The first statement changes the column default (already applied by the
// stack's own migrate run); the rest is the idempotent data migration.
const dataStatements = migration
  .split("--> statement-breakpoint")
  .map((s) => s.trim())
  .filter((s) => s.length > 0 && !s.startsWith('ALTER TABLE "clients" ALTER COLUMN'));

async function currentUserId(client: ApiClient): Promise<string> {
  const res = await fetch(`${client.apiUrl}/api/auth/get-session`, {
    headers: { Cookie: client.cookieHeader(), Accept: "application/json" },
  });
  const body = (await res.json()) as { user?: { id?: string } } | null;
  const id = body?.user?.id;
  if (!id) throw new Error("no session user");
  return id;
}

async function roleOf(id: string): Promise<string | undefined> {
  const [row] = await db.select({ role: memberships.role }).from(memberships).where(eq(memberships.id, id));
  return row?.role;
}

describe("owner role migration", () => {
  it("keeps the tenant creator as owner, demotes other full admins, and preserves service access", async () => {
    const creatorClient = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(creatorClient, "owner-mig-creator");
    const creatorId = await currentUserId(creatorClient);

    const mk = async (label: string) => {
      const c = await createApiClient();
      await createAuthenticatedAdmin(c, label);
      return currentUserId(c);
    };
    const secondId = await mk("owner-mig-second");
    const thirdId = await mk("owner-mig-third");
    const deleId = await mk("owner-mig-dele");
    const plainId = await mk("owner-mig-plain");

    const serviceId = crypto.randomUUID();
    await db.insert(user).values({
      id: serviceId,
      name: "svc",
      email: `svc-${serviceId}@example.com`,
      emailVerified: true,
      kind: "service",
    });

    const add = async (userId: string, role: string, team: string | null, at: string) => {
      const [row] = await db
        .insert(memberships)
        .values({ tenantId, userId, role, team, createdAt: new Date(at) })
        .returning();
      return row!.id;
    };
    // Legacy state: the creator's membership predates everyone else's.
    await db
      .update(memberships)
      .set({ role: "full_admin", createdAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(memberships.userId, creatorId));
    const [creatorMembership] = await db
      .select()
      .from(memberships)
      .where(eq(memberships.userId, creatorId));
    const creatorMid = creatorMembership!.id;
    const secondMid = await add(secondId, "full_admin", null, "2026-02-01T00:00:00Z");
    const thirdMid = await add(thirdId, "full_admin", null, "2026-03-01T00:00:00Z");
    const deleMid = await add(deleId, "delegated_admin", "red", "2026-03-02T00:00:00Z");
    const plainMid = await add(plainId, "member", null, "2026-03-03T00:00:00Z");
    const serviceMid = await add(serviceId, "full_admin", null, "2026-03-04T00:00:00Z");

    const [client] = await db
      .insert(clients)
      .values({ name: "legacy-svc", kind: "service", tenantId, apiRole: "full_admin" })
      .returning();
    const [clientDele] = await db
      .insert(clients)
      .values({ name: "legacy-svc-team", kind: "service", tenantId, apiRole: "delegated_admin", apiTeam: "red" })
      .returning();
    const [invite] = await db
      .insert(invites)
      .values({
        tenantId,
        email: "legacy.invitee@example.com",
        role: "full_admin",
        tokenHash: `hash-${crypto.randomUUID()}`,
        expiresAt: new Date(Date.now() + 86_400_000),
        invitedByUserId: creatorId,
      })
      .returning();

    for (const statement of dataStatements) await db.execute(sql.raw(statement));

    assert.equal(await roleOf(creatorMid), "owner");
    assert.equal(await roleOf(secondMid), "admin");
    assert.equal(await roleOf(thirdMid), "admin");
    assert.equal(await roleOf(deleMid), "team_admin");
    assert.equal(await roleOf(plainMid), "member");
    assert.equal(await roleOf(serviceMid), "owner", "service users keep their power");

    const [c1] = await db.select().from(clients).where(eq(clients.id, client!.id));
    const [c2] = await db.select().from(clients).where(eq(clients.id, clientDele!.id));
    assert.equal(c1?.apiRole, "owner");
    assert.equal(c2?.apiRole, "team_admin");
    const [inv] = await db.select().from(invites).where(eq(invites.id, invite!.id));
    assert.equal(inv?.role, "admin", "pending full_admin invites never mint owners");

    // Idempotent: a second run changes nothing.
    for (const statement of dataStatements) await db.execute(sql.raw(statement));
    assert.equal(await roleOf(creatorMid), "owner");
    assert.equal(await roleOf(secondMid), "admin");

    const tenantSso = await db.select().from(ssoConfigs).where(eq(ssoConfigs.tenantId, tenantId));
    assert.ok(tenantSso.every((s) => s.autoJoinRole !== "full_admin"));
  });
});

describe("/me permissions and deprecated spellings", () => {
  let client: ApiClient;
  let tenantId = "";

  before(async () => {
    client = await createApiClient();
    ({ tenantId } = await createAuthenticatedAdmin(client, "me-perms"));
  });

  it("returns role and effective permissions per membership", async () => {
    const me = await client.api<{
      memberships: { role: string; permissions: Record<string, string> }[];
    }>("/api/v1/me");
    const m = me.data.memberships[0]!;
    assert.equal(m.role, "owner");
    assert.equal(m.permissions["secrets:reveal"], "tenant");
    assert.equal(m.permissions["sso:manage"], "tenant");
    assert.equal(m.permissions["connection_credentials:create"], "own");
    assert.equal(m.permissions["platform_email:manage"], undefined, "single-tenant owners are operators; this stack is multi");
  });

  it("accepts deprecated role spellings on input and stores the new names", async () => {
    const res = await client.api<{ invite: { role: string }; token: string }>("/api/v1/settings/invites", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ email: "legacy.spelling@example.com", role: "delegated_admin", team: "red" }),
    });
    assert.equal(res.data.invite.role, "team_admin");
  });
});
