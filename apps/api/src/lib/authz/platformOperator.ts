import { eq } from "drizzle-orm";
import { db, user } from "@jackline/db";
import { getConfig } from "@jackline/shared";
import { parseOrgRole } from "@jackline/authz";
import type { AuthContext } from "../request/types.js";

/**
 * Platform operators manage deployment-wide settings (outbound email).
 * - `single` tenancy: the install has one organization, so its owners are the
 *   operators (unchanged behaviour for self-hosters).
 * - `multi` tenancy: only users whose email is in `JACKLINE_PLATFORM_ADMINS`.
 *   Tenant roles never grant it, otherwise any org creator could rewire email
 *   for every other tenant (review finding N1).
 */
export async function isPlatformOperator(auth: AuthContext): Promise<boolean> {
  const config = getConfig();
  if (config.isErr()) return false;
  if (config.value.JACKLINE_TENANCY === "single") {
    return parseOrgRole(auth.membership.role) === "owner";
  }
  const allowlist = config.value.JACKLINE_PLATFORM_ADMINS;
  if (allowlist.length === 0) return false;
  const [row] = await db
    .select({ email: user.email, verified: user.emailVerified })
    .from(user)
    .where(eq(user.id, auth.userId))
    .limit(1);
  return (
    row !== undefined &&
    row.verified === true &&
    allowlist.includes(row.email.toLowerCase())
  );
}
