import { err, ok, type Result } from "neverthrow";
import type { JacklineError } from "@jackline/shared";

/**
 * Which credential an attempt used. Ids only — never token material — so it
 * can go straight into logs (AGENTS.md §9).
 */
export type UpstreamAttemptAuth = {
  /** Secret row the bearer came from. */
  secretId: string | null;
  /** Upstream account (multi-account servers); null for legacy / shared rows. */
  upstreamAccountId: string | null;
  /** A refresh minted a new access token for this attempt. */
  refreshed: boolean;
};

/** One upstream attempt's failure; `authRejected` = upstream said 401 / invalid_token. */
export type UpstreamAttemptFailure = {
  error: JacklineError;
  authRejected: boolean;
  /** HTTP status the upstream reported, when known. */
  upstreamStatus?: number | null;
  /** Credential used; absent when the attempt failed before sending one. */
  auth?: UpstreamAttemptAuth | null;
};

/** Ids-only summary of a retried call, for one structured log line. */
export type AuthRetrySummary = {
  outcome: "ok" | "rejected_after_refresh" | "reauth" | "error";
  attempts: Array<{
    attempt: number;
    forceRefresh: boolean;
    ok: boolean;
    authRejected: boolean;
    upstreamStatus: number | null;
    secretId: string | null;
    upstreamAccountId: string | null;
    refreshed: boolean | null;
  }>;
};

/**
 * Run an upstream call; if the upstream rejects the bearer, force one OAuth
 * refresh and retry exactly once.
 *
 * A second rejection is reported as one of:
 * - `rejectedAfterRefresh(retry)` when the retry carried a *newly minted*
 *   token: the grant works, the upstream refuses the token anyway, so
 *   "expired, reconnect" would hide the real cause;
 * - `expiredError()` otherwise (no new token could be minted → reconnect).
 *
 * Refresh failures (reauth / transient) surface from `attempt(true)` as
 * non-`authRejected` failures and are returned unchanged.
 */
export async function callWithAuthRetry<T>(input: {
  attempt: (forceRefresh: boolean) => Promise<Result<T, UpstreamAttemptFailure>>;
  expiredError: () => JacklineError;
  rejectedAfterRefresh?: (retry: UpstreamAttemptFailure) => JacklineError;
  onRetry?: () => void;
  /** Called only when the call needed a retry or failed. */
  onSummary?: (summary: AuthRetrySummary) => void;
}): Promise<Result<T, JacklineError>> {
  const attempts: AuthRetrySummary["attempts"] = [];
  const record = (
    attempt: number,
    forceRefresh: boolean,
    result: Result<T, UpstreamAttemptFailure>,
  ) => {
    const failure = result.isErr() ? result.error : null;
    attempts.push({
      attempt,
      forceRefresh,
      ok: result.isOk(),
      authRejected: failure?.authRejected ?? false,
      upstreamStatus: failure?.upstreamStatus ?? null,
      secretId: failure?.auth?.secretId ?? null,
      upstreamAccountId: failure?.auth?.upstreamAccountId ?? null,
      refreshed: failure?.auth ? failure.auth.refreshed : null,
    });
  };
  const finish = (outcome: AuthRetrySummary["outcome"]) =>
    input.onSummary?.({ outcome, attempts });

  const first = await input.attempt(false);
  record(1, false, first);
  if (first.isOk()) return ok(first.value);
  if (!first.error.authRejected) {
    finish("error");
    return err(first.error.error);
  }

  input.onRetry?.();
  const retry = await input.attempt(true);
  record(2, true, retry);
  if (retry.isOk()) {
    finish("ok");
    return ok(retry.value);
  }
  if (retry.error.authRejected) {
    if (input.rejectedAfterRefresh && retry.error.auth?.refreshed === true) {
      finish("rejected_after_refresh");
      return err(input.rejectedAfterRefresh(retry.error));
    }
    finish("reauth");
    return err(input.expiredError());
  }
  finish("error");
  return err(retry.error.error);
}
