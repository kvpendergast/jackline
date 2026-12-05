import { JacklineError } from "../errors/index.js";
import { myAccessReconnectUrl } from "../myAccess/reconnectUrl.js";

/** Longest upstream error preview we put in errors / logs. */
export const UPSTREAM_ERROR_PREVIEW_MAX = 300;

const REDACTIONS: Array<[RegExp, string]> = [
  // Authorization header values, whatever the scheme.
  [/\b(Bearer|Basic)\s+[^\s"',;]+/gi, "$1 [redacted]"],
  // Google OAuth access / refresh tokens.
  [/\bya29\.[\w.-]+/g, "[redacted]"],
  [/\b1\/\/[\w.-]{10,}/g, "[redacted]"],
  // JWT-shaped strings (id tokens, signed access tokens).
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted]"],
  // key=value / "key": "value" credential pairs.
  [
    /\b(access_token|refresh_token|id_token|client_secret|token|code)=([^&\s"']+)/gi,
    "$1=[redacted]",
  ],
  [
    /"(access_token|refresh_token|id_token|client_secret|accessToken|refreshToken)"\s*:\s*"[^"]*"/gi,
    '"$1":"[redacted]"',
  ],
  // Email addresses (AGENTS.md §9: no emails in errors or logs).
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]"],
];

/**
 * Make upstream error text safe to show in a tool error or a log line:
 * strip anything credential- or email-shaped, collapse whitespace, truncate.
 * Upstream bodies are untrusted, so this runs on every preview we surface.
 */
export function sanitizeUpstreamErrorDetail(
  text: string,
  max = UPSTREAM_ERROR_PREVIEW_MAX,
): string {
  // Bound regex work on untrusted input before any pattern runs.
  let out = text.slice(0, 4_000);
  for (const [pattern, replacement] of REDACTIONS) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(/\s+/g, " ").trim();
  if (out.length > max) out = `${out.slice(0, max - 1)}…`;
  return out;
}

/**
 * Best-effort HTTP status of an upstream failure: the MCP SDK's
 * `StreamableHTTPError` carries it as `code`; tool `isError` text and Google
 * JSON error bodies carry it in the message.
 */
export function upstreamHttpStatusFromError(cause: unknown): number | null {
  if (cause && typeof cause === "object" && "code" in cause) {
    const code = (cause as { code: unknown }).code;
    if (typeof code === "number" && code >= 400 && code <= 599) return code;
  }
  const message = (
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : ""
  ).slice(0, 4_000);
  if (!message) return null;
  const jsonCode = /"code"\s*:\s*(4\d\d|5\d\d)\b/.exec(message);
  if (jsonCode) return Number(jsonCode[1]);
  if (/\bUNAUTHENTICATED\b|invalid authentication credentials|invalid_token/i.test(message)) {
    return 401;
  }
  if (/\bPERMISSION_DENIED\b|insufficient(?:_| )(?:authentication )?scopes?|insufficient(?:_| )permissions?|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(message)) {
    return 403;
  }
  const bare = /(?:^|[\s:(→])(401|403)\b/.exec(message);
  if (bare) return Number(bare[1]);
  return null;
}

/**
 * Why an upstream auth attempt failed, as far as the gateway can tell:
 * - `unauthenticated`: upstream rejected the bearer (401 / invalid_token).
 * - `forbidden`: upstream accepted who we are but refused the action (403 /
 *   policy / scope) — a refresh or reconnect does not change that.
 */
export type UpstreamAuthFailureClass = "unauthenticated" | "forbidden";

export function classifyUpstreamAuthFailure(input: {
  status: number | null;
  message: string;
}): UpstreamAuthFailureClass | null {
  if (input.status === 401) return "unauthenticated";
  if (input.status === 403) return "forbidden";
  const message = input.message.slice(0, 4_000);
  if (/invalid_token|invalid authentication credentials|expected oauth|unauthenticated/i.test(message)) {
    return "unauthenticated";
  }
  if (/permission_denied|insufficient(?:_| )(?:authentication )?scopes?|insufficient(?:_| )permissions?|ACCESS_TOKEN_SCOPE_INSUFFICIENT|forbidden/i.test(message)) {
    return "forbidden";
  }
  return null;
}

/**
 * The upstream rejected a bearer that Jackline had *just* refreshed
 * successfully. Unlike `expired_personal` (refresh itself failed → reconnect),
 * the grant is alive, so "expired or revoked" would be misleading: the
 * provider is refusing this account's token for some other reason (account
 * policy, wrong audience, API not enabled). Carries the upstream's own
 * (sanitized) message so the cause is visible.
 */
export class UpstreamTokenRejectedError extends JacklineError {
  readonly serverId: string;
  readonly serverName: string;
  readonly upstreamStatus: number | null;
  readonly upstreamDetail: string;
  readonly reconnectUrl: string;

  constructor(input: {
    webOrigin: string;
    serverId: string;
    serverName: string;
    upstreamStatus: number | null;
    upstreamDetail: string;
  }) {
    const detail = sanitizeUpstreamErrorDetail(input.upstreamDetail);
    const reconnectUrl = myAccessReconnectUrl(input.webOrigin, input.serverId);
    const status = input.upstreamStatus ?? "auth error";
    super(
      "FORBIDDEN",
      `${input.serverName} rejected a freshly refreshed OAuth token (upstream ${status}: ${detail || "no detail"}). ` +
        "The token refresh itself succeeded, so the grant is not expired; the provider is refusing this account's token. " +
        `Check the account's access settings with the provider (for example workspace admin policies), or reconnect in My Access: ${reconnectUrl}. ` +
        "Do not wipe or re-authenticate the Jackline MCP gateway credential.",
    );
    this.name = "UpstreamTokenRejectedError";
    this.serverId = input.serverId;
    this.serverName = input.serverName;
    this.upstreamStatus = input.upstreamStatus;
    this.upstreamDetail = detail;
    this.reconnectUrl = reconnectUrl;
  }
}
