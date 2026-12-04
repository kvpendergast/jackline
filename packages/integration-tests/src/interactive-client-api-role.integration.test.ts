import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { clients, db, memberships, user } from "@jackline/db";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * 0026: interactive clients that inherited the old owner/full_admin apiRole
 * default are narrowed to member. Service clients and their service-user
 * memberships are left alone.
 */

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(
  resolve(here, "../../db/drizzle/0026_downgrade_interactive_api_role.sql"),
  "utf8",
).trim();

async function apply(): Promise<void> {
  await db.execute(sql.raw(migration));
}

async function clientRow(id: string) {
  const [row] = await db
    .select({
      apiRole: clients.apiRole,
      apiTeam: clients.apiTeam,
      kind: clients.kind,
    })
    .from(clients)
    .where(eq(clients.id, id));
  return row;
}

async function membershipRole(userId: string, tenantId: string) {
  const [row] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(eq(memberships.userId, userId));
  void tenantId;
  return row?.role;
}

async function serviceUser(label: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(user).values({
    id,
    name: label,
    email: `${label}-${id}@example.com`,
    emailVerified: true,
    kind: "service",
  });
  return id;
}

describe("0026 interactive client apiRole downgrade", () => {
  it("narrows inherited owner on interactive clients and leaves service clients alone", async () => {
    const ownerClient = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(ownerClient, "i26-owner");

    const interactiveOwnerUser = await serviceUser("i26-interactive-owner");
    const interactiveFaUser = await serviceUser("i26-interactive-fa");
    const serviceOwnerUser = await serviceUser("i26-service-owner");
    const sharedUser = await serviceUser("i26-shared");

    await db.insert(memberships).values([
      { tenantId, userId: interactiveOwnerUser, role: "owner", team: null },
      { tenantId, userId: interactiveFaUser, role: "full_admin", team: null },
      { tenantId, userId: serviceOwnerUser, role: "owner", team: null },
      { tenantId, userId: sharedUser, role: "owner", team: null },
    ]);

    const [interactiveOwner] = await db
      .insert(clients)
      .values({
        name: "i26-interactive-owner",
        kind: "interactive",
        tenantId,
        apiRole: "owner",
        apiTeam: "stale-team",
        serviceUserId: interactiveOwnerUser,
      })
      .returning();
    const [interactiveLegacy] = await db
      .insert(clients)
      .values({
        name: "i26-interactive-full-admin",
        kind: "interactive",
        tenantId,
        apiRole: "full_admin",
        serviceUserId: interactiveFaUser,
      })
      .returning();
    const [interactiveMember] = await db
      .insert(clients)
      .values({
        name: "i26-interactive-member",
        kind: "interactive",
        tenantId,
        apiRole: "member",
      })
      .returning();
    const [interactiveAdmin] = await db
      .insert(clients)
      .values({
        name: "i26-interactive-admin",
        kind: "interactive",
        tenantId,
        apiRole: "admin",
      })
      .returning();
    const [serviceOwner] = await db
      .insert(clients)
      .values({
        name: "i26-service-owner",
        kind: "service",
        tenantId,
        apiRole: "owner",
        apiTeam: null,
        serviceUserId: serviceOwnerUser,
      })
      .returning();
    // Same service user is linked to both an interactive owner client and a
    // service client: the membership is the service client's authority.
    const [sharedInteractive] = await db
      .insert(clients)
      .values({
        name: "i26-shared-interactive",
        kind: "interactive",
        tenantId,
        apiRole: "owner",
        serviceUserId: sharedUser,
      })
      .returning();
    const [sharedService] = await db
      .insert(clients)
      .values({
        name: "i26-shared-service",
        kind: "service",
        tenantId,
        apiRole: "owner",
        serviceUserId: sharedUser,
      })
      .returning();

    await apply();

    const afterOwner = await clientRow(interactiveOwner!.id);
    assert.equal(afterOwner?.apiRole, "member");
    assert.equal(afterOwner?.apiTeam, null);
    assert.equal(await membershipRole(interactiveOwnerUser, tenantId), "member");

    const afterLegacy = await clientRow(interactiveLegacy!.id);
    assert.equal(afterLegacy?.apiRole, "member");
    assert.equal(await membershipRole(interactiveFaUser, tenantId), "member");

    assert.equal((await clientRow(interactiveMember!.id))?.apiRole, "member");
    assert.equal((await clientRow(interactiveAdmin!.id))?.apiRole, "admin");

    const afterService = await clientRow(serviceOwner!.id);
    assert.equal(afterService?.apiRole, "owner", "service clients are not narrowed");
    assert.equal(await membershipRole(serviceOwnerUser, tenantId), "owner");

    assert.equal((await clientRow(sharedInteractive!.id))?.apiRole, "member");
    assert.equal((await clientRow(sharedService!.id))?.apiRole, "owner");
    assert.equal(
      await membershipRole(sharedUser, tenantId),
      "owner",
      "membership stays owner when the user also backs a service client",
    );

    // Idempotent: a second run changes nothing, including already-narrowed rows.
    const firstUpdatedAt = (
      await db.select({ updatedAt: clients.updatedAt }).from(clients).where(eq(clients.id, interactiveOwner!.id))
    )[0]!.updatedAt;
    await apply();
    assert.equal((await clientRow(interactiveOwner!.id))?.apiRole, "member");
    assert.equal((await clientRow(serviceOwner!.id))?.apiRole, "owner");
    const secondUpdatedAt = (
      await db.select({ updatedAt: clients.updatedAt }).from(clients).where(eq(clients.id, interactiveOwner!.id))
    )[0]!.updatedAt;
    assert.equal(secondUpdatedAt.getTime(), firstUpdatedAt.getTime());
  });
});
