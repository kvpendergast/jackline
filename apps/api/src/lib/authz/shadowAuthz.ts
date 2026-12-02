import type { MiddlewareHandler } from "hono";
import { grantFor } from "@jackline/authz";
import { getConfig } from "@jackline/shared";
import type { JacklineEnv } from "../http/env.js";
import { actorFromAuth } from "./actor.js";
import type { RouteAccess } from "./routeAccess.js";

/**
 * Rollout step 1: evaluate the declared permission in shadow mode. Logs a
 * would-deny (ids and role only, no PII) and always continues; the existing
 * `requireAdmin` / `requireFullAdmin` middleware and service checks still
 * decide. Enforcement replaces this in step 2.
 */
export function shadowAuthz(
  routeKey: string,
  access: RouteAccess,
): MiddlewareHandler<JacklineEnv> {
  return async (c, next) => {
    if (access.kind === "permission") {
      const { auth, log } = c.get("tenantContext");
      const config = getConfig();
      // Until the operator allowlist lands, single-tenant installs treat
      // their full admins as the platform operator (current behaviour).
      const platformOperator =
        config.isOk() &&
        config.value.JACKLINE_TENANCY === "single" &&
        auth.membership.role === "full_admin";
      const actor = actorFromAuth(auth, { platformOperator });
      if (grantFor(actor, access.permission) === null) {
        log.warn(
          {
            authz: "shadow",
            route: routeKey,
            permission: access.permission,
            role: auth.membership.role,
            authMethod: auth.method,
          },
          "authz.shadow.wouldDeny",
        );
      }
    }
    await next();
  };
}
