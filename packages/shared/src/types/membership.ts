import z from "zod";

/** Jackline membership roles for control-plane access. */
export const MembershipRoleSchema = z.enum([
  "owner",
  "admin",
  "team_admin",
  "member",
]);

/** Spellings accepted on input for one release; stored and returned as the new names. */
export const LEGACY_MEMBERSHIP_ROLES = {
  full_admin: "owner",
  delegated_admin: "team_admin",
} as const;

/**
 * Role as accepted from API clients: the four roles plus the deprecated
 * `full_admin` / `delegated_admin` spellings, normalized to the new names.
 */
export const MembershipRoleInputSchema = z
  .enum(["owner", "admin", "team_admin", "member", "full_admin", "delegated_admin"])
  .transform(
    (role): z.infer<typeof MembershipRoleSchema> =>
      role === "full_admin"
        ? "owner"
        : role === "delegated_admin"
          ? "team_admin"
          : role,
  );

export const PublicMembershipSchema = z.strictObject({
  id: z.uuid(),
  userId: z.string(),
  tenantId: z.uuid(),
  role: MembershipRoleSchema,
  team: z.string().nullable(),
});

export type MembershipRole = z.infer<typeof MembershipRoleSchema>;
export type PublicMembership = z.infer<typeof PublicMembershipSchema>;
