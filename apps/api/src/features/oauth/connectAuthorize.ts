import {
  googleAuthorizeExtraParams,
  isGoogleAuthorizeUrl,
  scopesWithOpenIdEmail,
} from "@jackline/shared";

/**
 * Authorize extras and scopes for an upstream Connect start. Pure so the
 * Google auth URL can be unit-tested without a database.
 */
export function connectAuthorizeQuery(input: {
  authorizeUrl: string;
  catalogExtraParams?: Record<string, string> | undefined;
  oauthScopes: string | null | undefined;
  resource?: string | null | undefined;
}): {
  extraParams: Record<string, string> | null;
  scopes: string | null;
} {
  const google = isGoogleAuthorizeUrl(input.authorizeUrl);
  const authorizeExtra: Record<string, string> = google
    ? googleAuthorizeExtraParams(input.catalogExtraParams)
    : { ...(input.catalogExtraParams ?? {}) };
  if (input.resource) {
    authorizeExtra["resource"] = input.resource;
  }
  return {
    extraParams: Object.keys(authorizeExtra).length > 0 ? authorizeExtra : null,
    scopes: google
      ? scopesWithOpenIdEmail(input.oauthScopes)
      : (input.oauthScopes ?? null),
  };
}
