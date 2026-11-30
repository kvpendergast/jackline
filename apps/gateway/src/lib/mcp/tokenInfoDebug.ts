/**
 * TEMPORARY diagnostic — remove once the Google upstream 401 investigation is
 * closed. TODO(upstream-auth-diagnostics): delete this module, its call site in
 * upstreamClient.ts and JACKLINE_DEBUG_UPSTREAM_TOKENINFO.
 *
 * When JACKLINE_DEBUG_UPSTREAM_TOKENINFO=true and a Google upstream rejects a
 * bearer, ask Google's tokeninfo endpoint what the token is (client id,
 * scopes, expiry, whose account) and log an ids-only summary. The token is
 * sent in a POST body (never a URL) and never logged; the account email is
 * reduced to its domain plus "matches the connected account" yes/no.
 */
import type { Logger } from "pino";
import { z } from "zod";
import {
  normalizeAccountEmail,
  sanitizeUpstreamErrorDetail,
} from "@jackline/shared";

/** Fixed Google endpoint: not user-supplied, so no SSRF surface. */
export const GOOGLE_TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";

const GOOGLE_TOKEN_HOSTS = new Set([
  "oauth2.googleapis.com",
  "accounts.google.com",
  "www.googleapis.com",
]);

const TOKENINFO_TIMEOUT_MS = 5_000;

/** True only for Google's OAuth token endpoints (https). */
export function isGoogleTokenEndpoint(tokenUrl: string | null | undefined): boolean {
  if (!tokenUrl) return false;
  try {
    const url = new URL(tokenUrl);
    return url.protocol === "https:" && GOOGLE_TOKEN_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

const TokenInfoSchema = z.object({
  aud: z.string().optional(),
  azp: z.string().optional(),
  scope: z.string().optional(),
  expires_in: z.union([z.string(), z.number()]).optional(),
  email: z.string().optional(),
  email_verified: z.union([z.string(), z.boolean()]).optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export type TokenInfoSummary = {
  aud: string | null;
  azp: string | null;
  scopes: string[];
  expiresIn: number | null;
  emailVerified: boolean | null;
  /** Domain only, e.g. "example.com". */
  emailDomain: string | null;
  /** tokeninfo email === stored account email (null when either is unknown). */
  emailMatchesAccount: boolean | null;
};

export function summarizeTokenInfo(
  info: z.infer<typeof TokenInfoSchema>,
  storedEmail: string | null,
): TokenInfoSummary {
  const email = normalizeAccountEmail(info.email);
  const stored = normalizeAccountEmail(storedEmail);
  const expires =
    info.expires_in == null ? null : Number.parseInt(String(info.expires_in), 10);
  return {
    aud: info.aud ?? null,
    azp: info.azp ?? null,
    scopes: (info.scope ?? "").split(/\s+/).filter(Boolean),
    expiresIn: Number.isFinite(expires) ? expires : null,
    emailVerified:
      info.email_verified == null ? null : String(info.email_verified) === "true",
    emailDomain: email?.split("@")[1] ?? null,
    emailMatchesAccount: email && stored ? email === stored : null,
  };
}

export type TokenInfoDebugInput = {
  log: Logger;
  enabled: boolean;
  tokenUrl: string | null;
  accessToken: string;
  /** Lazily loaded so the DB is only touched when the flag is on. */
  loadStoredEmail: () => Promise<string | null>;
  /** Ids only (serverId, secretId, upstreamAccountId, attempt, …). */
  context: Record<string, string | number | boolean | null>;
  fetchImpl?: typeof fetch;
};

/** Never throws; no-op unless enabled and the token came from Google. */
export async function logGoogleTokenInfo(input: TokenInfoDebugInput): Promise<void> {
  if (!input.enabled || !isGoogleTokenEndpoint(input.tokenUrl)) return;
  const doFetch = input.fetchImpl ?? fetch;
  try {
    const res = await doFetch(GOOGLE_TOKENINFO_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ access_token: input.accessToken }),
      signal: AbortSignal.timeout(TOKENINFO_TIMEOUT_MS),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const parsed = TokenInfoSchema.safeParse(json);
    if (!res.ok || !parsed.success) {
      input.log.warn(
        {
          ...input.context,
          tokeninfoStatus: res.status,
          tokeninfoError: parsed.success
            ? sanitizeUpstreamErrorDetail(
                parsed.data.error_description ?? parsed.data.error ?? "",
              ) || null
            : "unparseable response",
        },
        "upstreamClient.tokeninfo (debug, temporary): Google rejected the token",
      );
      return;
    }
    let storedEmail: string | null = null;
    try {
      storedEmail = await input.loadStoredEmail();
    } catch {
      storedEmail = null;
    }
    input.log.warn(
      {
        ...input.context,
        tokeninfoStatus: res.status,
        tokeninfo: summarizeTokenInfo(parsed.data, storedEmail),
      },
      "upstreamClient.tokeninfo (debug, temporary)",
    );
  } catch (cause) {
    input.log.warn(
      {
        ...input.context,
        tokeninfoError: sanitizeUpstreamErrorDetail(
          cause instanceof Error ? cause.message : "unknown error",
        ),
      },
      "upstreamClient.tokeninfo (debug, temporary): lookup failed",
    );
  }
}
