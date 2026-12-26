import { err, ok, type Result } from "neverthrow";
import { BadRequestError, type JacklineError } from "../errors/index.js";

export type AuthorizationResponseIssInput = {
  /** Issuer recorded from validated AS metadata when Connect started. */
  recordedIssuer: string | null;
  /**
   * True when AS metadata set `authorization_response_iss_parameter_supported`.
   * RFC 9207 §2.4 / MCP Authorization Response Validation.
   */
  issParameterSupported: boolean;
  /** `iss` query parameter from the authorization response, if present. */
  responseIss: string | undefined;
};

/**
 * Validate the RFC 9207 `iss` authorization response parameter.
 *
 * Comparison is simple string equality (RFC 3986 §6.2.1). Callers MUST NOT
 * normalize scheme/host case, default ports, trailing slashes, or percent
 * encoding before calling this (MCP 2026-07-28 Authorization Response
 * Validation).
 *
 * | advertised | iss present | action |
 * | true       | yes         | compare to recorded issuer |
 * | true       | no          | reject |
 * | false/absent | yes       | compare to recorded issuer |
 * | false/absent | no        | proceed |
 */
export function validateAuthorizationResponseIss(
  input: AuthorizationResponseIssInput,
): Result<void, JacklineError> {
  const responseIss =
    input.responseIss !== undefined && input.responseIss !== ""
      ? input.responseIss
      : undefined;

  if (input.issParameterSupported && responseIss === undefined) {
    return err(
      new BadRequestError(
        "OAuth authorization response missing required iss parameter",
      ),
    );
  }

  if (responseIss === undefined) {
    return ok(undefined);
  }

  if (!input.recordedIssuer) {
    return err(
      new BadRequestError(
        "OAuth authorization response included iss but the expected issuer was not recorded",
      ),
    );
  }

  // Simple string comparison — no URL normalization (RFC 9207 §2.4).
  if (responseIss !== input.recordedIssuer) {
    return err(
      new BadRequestError(
        "OAuth issuer mismatch — authorization response rejected",
      ),
    );
  }

  return ok(undefined);
}
