import {
  isGoogleAuthorizeUrl,
  type PublicOAuthApp,
} from "@jackline/shared";

function isGoogleTokenUrl(tokenUrl: string | null | undefined): boolean {
  if (!tokenUrl) return false;
  try {
    return new URL(tokenUrl).hostname === "oauth2.googleapis.com";
  } catch {
    return false;
  }
}

/** Prefer the saved Google shared app with the most linked servers. */
export function pickSavedGoogleOauthAppId(
  apps: readonly PublicOAuthApp[],
): string {
  const google = apps.filter(
    (app) =>
      isGoogleAuthorizeUrl(app.authorizeUrl) || isGoogleTokenUrl(app.tokenUrl),
  );
  if (google.length === 0) return "";
  return [...google].sort(
    (a, b) => b.linkedServerCount - a.linkedServerCount,
  )[0]!.id;
}
