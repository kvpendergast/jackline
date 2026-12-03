import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hono } from "hono";
import { loadConfig } from "@jackline/shared";
import type { JacklineEnv } from "../http/env.js";
import type { RouteAccess } from "./routeAccess.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://jackline:unused@127.0.0.1:1/jackline",
  JACKLINE_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  BETTER_AUTH_SECRET: "enforce-test-secret-not-used-anywhere-00",
  BETTER_AUTH_URL: "http://127.0.0.1:8080",
});
if (config.isErr()) throw config.error;
const { enforceAuthz } = await import("./enforceAuthz.js");
const { jacklineOnError } = await import("../http/mapError.js");

type Logged = { obj: Record<string, unknown>; msg: string };

function appWith(role: string, access: RouteAccess) {
  const warnings: Logged[] = [];
  const log = {
    warn: (obj: Record<string, unknown>, msg: string) => warnings.push({ obj, msg }),
  };
  const app = new Hono<JacklineEnv>();
  app.onError(jacklineOnError);
  app.use("*", async (c, next) => {
    c.set("tenantContext", {
      requestId: "req-1",
      log,
      auth: {
        userId: "user-1",
        tenantId: "tenant-1",
        membership: { id: "m-1", role, team: null },
        method: "session",
      },
    } as never);
    await next();
  });
  app.get("/x", enforceAuthz("GET /api/v1/x", access), (c) => c.text("handled"));
  return { app, warnings };
}

describe("enforceAuthz", () => {
  it("denies with 403 and logs ids only when the permission is missing", async () => {
    const { app, warnings } = appWith("member", { kind: "permission", permission: "secrets:read" });
    const res = await app.request("/x");
    assert.equal(res.status, 403);
    assert.notEqual(await res.text(), "handled");
    assert.deepEqual(warnings.map((w) => w.msg), ["authz.denied"]);
    assert.deepEqual(warnings[0]?.obj, {
      authz: "deny",
      route: "GET /api/v1/x",
      permission: "secrets:read",
      role: "member",
      authMethod: "session",
    });
  });

  it("allows when the role holds the permission", async () => {
    const { app, warnings } = appWith("full_admin", { kind: "permission", permission: "secrets:read" });
    const res = await app.request("/x");
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "handled");
    assert.equal(warnings.length, 0);
  });

  it("unknown roles are denied", async () => {
    const { app } = appWith("superuser", { kind: "permission", permission: "servers:read" });
    assert.equal((await app.request("/x")).status, 403);
  });

  it("does not evaluate selfService routes", async () => {
    const { app } = appWith("unknown_role", { kind: "selfService", reason: "own notifications" });
    assert.equal((await app.request("/x")).status, 200);
  });

  it("team admins are admitted to team-scoped admin routes but not owner-only ones", async () => {
    const allowed = appWith("delegated_admin", { kind: "permission", permission: "members:list_memberships" });
    assert.equal((await allowed.app.request("/x")).status, 200);
    const refused = appWith("delegated_admin", { kind: "permission", permission: "sso:manage" });
    assert.equal((await refused.app.request("/x")).status, 403);
  });
});
