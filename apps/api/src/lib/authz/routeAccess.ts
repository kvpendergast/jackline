import { createRoute, type RouteConfig } from "@hono/zod-openapi";
import type { Permission } from "@jackline/authz";

/**
 * Every route declares exactly one access field. TypeScript rejects a route
 * with none or more than one, so "forgot the check" can't compile (OWASP
 * deny-by-default; review findings H1/H2 came from routes with no check).
 *
 * - `permission`: needs this org-role permission (object scope is still
 *   enforced in the service).
 * - `selfService`: any authenticated caller acting on their own account; the
 *   reason says why no permission applies.
 * - `public`: no Jackline session/membership (may authenticate itself, e.g.
 *   OAuth client secret, SCIM token); the reason is reviewed in PRs.
 */
type PermissionAccess = {
  permission: Permission;
  public?: never;
  selfService?: never;
};
type PublicAccess = { public: string; permission?: never; selfService?: never };
type SelfServiceAccess = {
  selfService: string;
  permission?: never;
  public?: never;
};
export type RouteAccessDeclaration =
  | PermissionAccess
  | PublicAccess
  | SelfServiceAccess;

/** Normalized access, carried next to the route (never sent to OpenAPI). */
export type RouteAccess =
  | { kind: "permission"; permission: Permission }
  | { kind: "public"; reason: string }
  | { kind: "selfService"; reason: string };

export type AccessRoute<R extends RouteConfig = RouteConfig> = R & {
  readonly access: RouteAccess;
};

export function toRouteAccess(declaration: RouteAccessDeclaration): RouteAccess {
  if (declaration.permission !== undefined) {
    return { kind: "permission", permission: declaration.permission };
  }
  if (declaration.public !== undefined) {
    return { kind: "public", reason: declaration.public };
  }
  return { kind: "selfService", reason: declaration.selfService };
}

/**
 * `createRoute` plus a required access declaration. The access field is
 * stripped from the OpenAPI config and kept as `route.access`.
 */
export function defineRoute<
  P extends string,
  R extends Omit<RouteConfig, "path"> & { path: P } & RouteAccessDeclaration,
>(config: R) {
  const { permission, public: publicReason, selfService, ...rest } = config;
  const access = toRouteAccess({
    permission,
    public: publicReason,
    selfService,
  } as RouteAccessDeclaration);
  const route = createRoute(rest as unknown as R);
  // Keep `R` (not `Omit<R, …>`) so handler typing via `RouteHandler<typeof
  // route>` still sees the request/response schemas; the access keys are
  // removed at runtime above and only `access` is attached.
  return Object.assign(route, { access }) as typeof route & {
    readonly access: RouteAccess;
  };
}

/** `METHOD /path` with Hono-style params, as mounted (used in logs and tests). */
export function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path.replaceAll(/\/{(.+?)}/g, "/:$1")}`;
}
