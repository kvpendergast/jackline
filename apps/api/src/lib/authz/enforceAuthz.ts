import type { MiddlewareHandler } from "hono";
import { grantFor } from "@jackline/authz";
import { ForbiddenError } from "@jackline/shared";
import type { JacklineEnv } from "../http/env.js";
import { actorFromAuth } from "./actor.js";
import { isPlatformOperator } from "./platformOperator.js";
import type { RouteAccess } from "./routeAccess.js";

/**
 * Function-level authorization for tenant routes: the route's declared
 * permission must be granted to the caller's role (deny by default). Object
 * level checks (own / team / tenant scope) still run in the service, with
 * `authorize` / `scopeFilter`.
 *
 * Denials are logged with ids and role only (no PII) so they can be audited.
 */
export function enforceAuthz(
  routeKey: string,
  access: RouteAccess,
): MiddlewareHandler<JacklineEnv> {
  return async (c, next) => {
    if (access.kind === "permission") {
      const { auth, log } = c.get("tenantContext");
      const platformOperator = access.permission.startsWith("platform_")
        ? await isPlatformOperator({
            userId: auth.userId,
            role: auth.membership.role,
          })
        : false;
      const actor = actorFromAuth(auth, { platformOperator });
      if (grantFor(actor, access.permission) === null) {
        log.warn(
          {
            authz: "deny",
            route: routeKey,
            permission: access.permission,
            role: auth.membership.role,
            authMethod: auth.method,
          },
          "authz.denied",
        );
        throw new ForbiddenError(`Missing permission ${access.permission}`);
      }
    }
    await next();
  };
}
