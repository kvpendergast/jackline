import { err, ok, type Result } from "neverthrow";

/**
 * Tenant SSO account-linking guard.
 *
 * Tenant SSO providers (`oidc-<tenantId>`) are configured by a tenant admin,
 * and in multi-tenant mode anyone can create a tenant. Their IdP can therefore
 * assert any email and any `email_verified` value. Better Auth's implicit
 * account linking would attach such a login to an existing user with the same
 * email, so a tenant IdP must never be trusted to vouch for an address that
 * already belongs to a Jackline user.
 *
 * Rule: an account row for a tenant SSO provider may only be created for a
 * user that was created by the same auth request (first sign-in through that
 * provider). Returning users already have their `(providerId, accountId)` row
 * and never reach account creation. Everything else — implicit linking during
 * sign-in, explicit `linkSocial`, ID-token sign-in — is refused.
 *
 * The operator-configured `oidc-env` provider and the platform `google`
 * provider are not tenant-controlled and are not affected.
 *
 * Follow-up: DNS-verified tenant domains would let a tenant IdP link users on
 * domains the tenant has proven it owns.
 */

/** Operator-configured OIDC provider id (env, not tenant-controlled). */
export const OPERATOR_OIDC_PROVIDER_ID = "oidc-env" as const;

/** Error code surfaced as `?error=` on the login page. */
export const TENANT_SSO_LINK_REFUSED_CODE = "sso_account_not_linked" as const;

/** Deliberately generic: does not say whether the email has an account. */
export const TENANT_SSO_LINK_REFUSED_MESSAGE =
  "Single sign-on could not be used for this account";

/** True for per-tenant SSO providers (admin-supplied issuer). */
export function isTenantSsoProviderId(providerId: string): boolean {
  return (
    providerId.startsWith("oidc-") && providerId !== OPERATOR_OIDC_PROVIDER_ID
  );
}

export type TenantSsoLinkRefusedReason =
  | "no_request_context"
  | "user_not_found"
  | "user_predates_sign_in";

export class TenantSsoLinkRefused extends Error {
  readonly code = TENANT_SSO_LINK_REFUSED_CODE;
  constructor(readonly reason: TenantSsoLinkRefusedReason) {
    super(TENANT_SSO_LINK_REFUSED_MESSAGE);
    this.name = "TenantSsoLinkRefused";
  }
}

export type TenantSsoAccountCreateInput = {
  providerId: string;
  /** Email of the user the account row would attach to (null if not found). */
  targetUserEmail: string | null;
  /** Emails of users created earlier in this same auth request. */
  emailsCreatedThisRequest: ReadonlySet<string> | null;
};

/** Pure policy: may this account row be created? */
export function decideTenantSsoAccountCreate(
  input: TenantSsoAccountCreateInput,
): Result<void, TenantSsoLinkRefused> {
  if (!isTenantSsoProviderId(input.providerId)) return ok(undefined);
  if (input.emailsCreatedThisRequest == null) {
    return err(new TenantSsoLinkRefused("no_request_context"));
  }
  if (input.targetUserEmail == null) {
    return err(new TenantSsoLinkRefused("user_not_found"));
  }
  if (!input.emailsCreatedThisRequest.has(input.targetUserEmail.toLowerCase())) {
    return err(new TenantSsoLinkRefused("user_predates_sign_in"));
  }
  return ok(undefined);
}

/**
 * Users created during one auth request, keyed by Better Auth's endpoint
 * context object (one per request; garbage-collected with it).
 */
const createdInRequest = new WeakMap<object, Set<string>>();

export function recordUserCreatedInRequest(
  requestContext: object | null | undefined,
  email: unknown,
): void {
  if (!requestContext || typeof email !== "string") return;
  const set = createdInRequest.get(requestContext) ?? new Set<string>();
  set.add(email.toLowerCase());
  createdInRequest.set(requestContext, set);
}

export function emailsCreatedInRequest(
  requestContext: object | null | undefined,
): ReadonlySet<string> | null {
  if (!requestContext) return null;
  return createdInRequest.get(requestContext) ?? new Set<string>();
}
