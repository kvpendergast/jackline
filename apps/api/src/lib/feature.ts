import type { RouteConfig, RouteHandler } from "@hono/zod-openapi";
import type { JacklineEnv } from "./http/env.js";
import type { AccessRoute, RouteAccess } from "./authz/routeAccess.js";

export type FeatureRoute = {
  // RouteConfig is the createRoute return shape; handler is typed loosely at the registry boundary
  route: RouteConfig;
  handler: RouteHandler<any, JacklineEnv>;
  /** Declared access (see `defineRoute`); required for every mounted route. */
  access: RouteAccess;
};

export type AppSlice = {
  name: string;
  routes: FeatureRoute[];
};

/**
 * Pair matching route/handler keys into an AppSlice route list (stable order).
 * Routes must come from `defineRoute`, so a route without an access
 * declaration is a type error here.
 */
export function featureRoutes<const K extends string>(
  routes: Record<K, AccessRoute>,
  handlers: Record<K, RouteHandler<any, JacklineEnv>>,
  order: readonly K[],
): FeatureRoute[] {
  return order.map((key) => {
    const { access, ...rest } = routes[key];
    // Same object minus `access`, so OpenAPI registration never sees it.
    const route: RouteConfig = rest as RouteConfig;
    return { route, handler: handlers[key], access };
  });
}
