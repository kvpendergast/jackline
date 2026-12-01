import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { featureRoutes } from "../feature.js";
import { defineRoute, routeKey, toRouteAccess } from "./routeAccess.js";

const responses = { 200: { description: "OK" } } as const;

describe("defineRoute", () => {
  it("moves the access field off the OpenAPI config", () => {
    const route = defineRoute({ method: "get", path: "/things/{id}", permission: "servers:read", responses });
    assert.deepEqual(route.access, { kind: "permission", permission: "servers:read" });
    assert.equal("permission" in route, false);
    assert.equal(route.getRoutingPath(), "/things/:id");
  });

  it("normalizes public and selfService", () => {
    assert.deepEqual(toRouteAccess({ public: "probe" }), { kind: "public", reason: "probe" });
    assert.deepEqual(toRouteAccess({ selfService: "own account" }), { kind: "selfService", reason: "own account" });
  });

  it("featureRoutes keeps access beside the route, not inside it", () => {
    const routes = { get: defineRoute({ method: "get", path: "/x", public: "test route", responses }) };
    const [entry] = featureRoutes(routes, { get: (c) => c.json({}) }, ["get"] as const);
    assert.deepEqual(entry?.access, { kind: "public", reason: "test route" });
    assert.equal("access" in (entry?.route ?? {}), false);
  });

  it("routeKey uses mounted Hono params", () => {
    assert.equal(routeKey("delete", "/api/v1/roles/{id}/tools/{toolId}"), "DELETE /api/v1/roles/:id/tools/:toolId");
  });
});

/* Compile-time contract (checked by `pnpm typecheck`, never executed). */
export function typeContract() {
  // @ts-expect-error a route must declare access
  defineRoute({ method: "get", path: "/a", responses });
  // @ts-expect-error only one access field
  defineRoute({ method: "get", path: "/b", permission: "servers:read", public: "x", responses });
  // @ts-expect-error unknown permission
  defineRoute({ method: "get", path: "/c", permission: "servers:explode", responses });
  // @ts-expect-error featureRoutes rejects routes that skipped defineRoute
  featureRoutes({ get: { method: "get", path: "/d", responses } }, { get: (c) => c.json({}) }, ["get"] as const);
}
