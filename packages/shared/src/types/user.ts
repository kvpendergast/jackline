import z from "zod";

export const UserKindSchema = z.enum(["human", "service"]);

export const PublicUserSchema = z.strictObject({
  id: z.string(),
  email: z.email(),
  name: z.string(),
  kind: UserKindSchema,
  emailVerified: z.boolean(),
});

/** User as listed in the tenant: `email` is `null` in the member directory (names only, L5). */
export const DirectoryUserSchema = PublicUserSchema.extend({
  email: z.email().nullable(),
});

export type UserKind = z.infer<typeof UserKindSchema>;
export type PublicUser = z.infer<typeof PublicUserSchema>;
export type DirectoryUser = z.infer<typeof DirectoryUserSchema>;
