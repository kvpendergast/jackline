import z from "zod";
import { MembershipRoleInputSchema, MembershipRoleSchema } from "./membership.js";

export const ClientKindSchema = z.enum(["interactive", "service"]);

export const ClientRegistrationTypeSchema = z.enum([
  "static",
  "cimd",
  "dcr",
  "pre_registered",
]);

export const PublicClientSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  kind: ClientKindSchema,
  tenantId: z.uuid(),
  /** Member owner for self-serve clients; null = org/admin-managed. */
  ownerUserId: z.string().nullable(),
  /** True when an OAuth2 client_secret has been minted. */
  hasClientSecret: z.boolean(),
  /** Role assumed by client_credentials tokens. */
  apiRole: MembershipRoleSchema,
  apiTeam: z.string().nullable(),
  clientSecretRotatedAt: z.iso.datetime().nullable(),
  /** First-party system client key; null for user-created clients. */
  systemKey: z.string().nullable(),
  registrationType: ClientRegistrationTypeSchema,
  redirectUris: z.array(z.string()),
  applicationType: z.enum(["native", "web"]).nullable(),
  metadataUrl: z.string().nullable(),
  oauthClientId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const MintedClientCredentialsSchema = z.strictObject({
  clientId: z.uuid(),
  clientSecret: z.string().min(1),
  tokenUrl: z.string().url(),
  apiRole: MembershipRoleSchema,
  apiTeam: z.string().nullable(),
});

export const RotateClientCredentialsBodySchema = z.strictObject({
  apiRole: MembershipRoleInputSchema.optional(),
  apiTeam: z.string().min(1).nullable().optional(),
});

export const OauthTokenResponseSchema = z.strictObject({
  access_token: z.string().min(1),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int().positive(),
});

export type PublicClient = z.infer<typeof PublicClientSchema>;
export type ClientKind = z.infer<typeof ClientKindSchema>;
export type ClientRegistrationType = z.infer<
  typeof ClientRegistrationTypeSchema
>;
export type MintedClientCredentials = z.infer<
  typeof MintedClientCredentialsSchema
>;
export type RotateClientCredentialsBody = z.infer<
  typeof RotateClientCredentialsBodySchema
>;
export type OauthTokenResponse = z.infer<typeof OauthTokenResponseSchema>;

/** OAuth2 access token prefix for Jackline Admin API. */
export const JACKLINE_ACCESS_TOKEN_PREFIX = "jackline_at_" as const;
/** OAuth2 client_secret prefix. */
export const JACKLINE_CLIENT_SECRET_PREFIX = "jackline_cs_" as const;

/** Default access token lifetime (seconds). */
export const JACKLINE_ACCESS_TOKEN_TTL_SECONDS = 3600 as const;

/** Public path for the client_credentials token endpoint. */
export const OAUTH_TOKEN_PATH = "/api/v1/oauth/token" as const;

export function oauthTokenUrl(apiBase: string): string {
  return `${apiBase.replace(/\/$/, "")}${OAUTH_TOKEN_PATH}`;
}
