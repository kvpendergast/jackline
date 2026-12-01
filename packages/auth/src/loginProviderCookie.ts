import { createHmac, timingSafeEqual } from "node:crypto";

export const LOGIN_PROVIDER_COOKIE = "jackline_login_provider";
const COOKIE_MAX_AGE_SEC = 600;

/**
 * Sign a short-lived UI cookie that records which OAuth/SSO provider was
 * used. `providerSlug` is a non-secret path segment such as `google`, not a
 * password; HMAC-SHA256 plus timing-safe compare is the right construct.
 */
export function signLoginProvider(providerSlug: string, secret: string): string {
  const sig = createHmac("sha256", secret)
    .update(providerSlug)
    .digest("base64url");
  return `${providerSlug}.${sig}`;
}

export function verifyLoginProvider(
  value: string | undefined,
  secret: string,
): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const providerSlug = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = createHmac("sha256", secret)
    .update(providerSlug)
    .digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  return providerSlug;
}

export function loginProviderCookieHeader(
  providerSlug: string,
  secret: string,
  options?: { secure?: boolean },
): string {
  const signed = signLoginProvider(providerSlug, secret);
  const secure = options?.secure ? "; Secure" : "";
  return `${LOGIN_PROVIDER_COOKIE}=${encodeURIComponent(signed)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SEC}${secure}`;
}
