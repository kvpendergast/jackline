import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hono } from "hono";
import type { JacklineEnv } from "../http/env.js";
import { shadowAuthz } from "./shadowAuthz.js";
import type { RouteAccess } from "./routeAccess.js";

type Logged = { obj: Record<string, unknown>; msg: string };

function appWith(role: string, access: RouteAccess) {
  const warnings: Logged[] = [];
  const log = {
    warn: (obj: Record<string, unknown>, msg: string) => warnings.push({ obj, msg }),
  };
  const app = new Hono<JacklineEnv>();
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
  app.get("/x", shadowAuthz("GET /api/v1/x", access), (c) => c.text("handled"));
  return { app, warnings };
}

describe("shadowAuthz", () => {
  it("logs a would-deny but still runs the handler", async () => {
    const { app, warnings } = appWith("member", { kind: "permission", permission: "secrets:read" });
    const res = await app.request("/x");
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "handled");
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.msg, "authz.shadow.wouldDeny");
    assert.deepEqual(warnings[0]?.obj, {
      authz: "shadow",
      route: "GET /api/v1/x",
      permission: "secrets:read",
      role: "member",
      authMethod: "session",
    });
  });

  it("is silent when the permission is granted", async () => {
    const { app, warnings } = appWith("full_admin", { kind: "permission", permission: "secrets:read" });
    assert.equal((await app.request("/x")).status, 200);
    assert.equal(warnings.length, 0);
  });

  it("never evaluates selfService routes", async () => {
    const { app, warnings } = appWith("unknown_role", { kind: "selfService", reason: "own notifications" });
    assert.equal((await app.request("/x")).status, 200);
    assert.equal(warnings.length, 0);
  });
});
