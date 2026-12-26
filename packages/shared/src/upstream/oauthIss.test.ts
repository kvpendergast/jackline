import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateAuthorizationResponseIss } from "./oauthIss.js";

const ISSUER = "https://auth.example.com";

describe("validateAuthorizationResponseIss", () => {
  it("accepts a matching iss", () => {
    const result = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: true,
      responseIss: ISSUER,
    });
    assert.ok(result.isOk());
  });

  it("rejects a mismatched iss", () => {
    const result = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: true,
      responseIss: "https://evil.example.com",
    });
    assert.ok(result.isErr());
    assert.equal(result.error.code, "BAD_REQUEST");
    assert.match(result.error.message, /issuer mismatch/i);
  });

  it("rejects a missing iss when the AS advertised iss support", () => {
    const result = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: true,
      responseIss: undefined,
    });
    assert.ok(result.isErr());
    assert.equal(result.error.code, "BAD_REQUEST");
    assert.match(result.error.message, /missing required iss/i);
  });

  it("proceeds when iss is missing and the AS did not advertise iss support", () => {
    const result = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: false,
      responseIss: undefined,
    });
    assert.ok(result.isOk());
  });

  it("compares a present iss even when the AS did not advertise iss support", () => {
    const mismatch = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: false,
      responseIss: "https://evil.example.com",
    });
    assert.ok(mismatch.isErr());

    const match = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: false,
      responseIss: ISSUER,
    });
    assert.ok(match.isOk());
  });

  it("does not normalize trailing slashes or host case before comparison", () => {
    const slash = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: true,
      responseIss: `${ISSUER}/`,
    });
    assert.ok(slash.isErr());

    const hostCase = validateAuthorizationResponseIss({
      recordedIssuer: ISSUER,
      issParameterSupported: true,
      responseIss: "https://AUTH.example.com",
    });
    assert.ok(hostCase.isErr());
  });

  it("rejects a present iss when no expected issuer was recorded", () => {
    const result = validateAuthorizationResponseIss({
      recordedIssuer: null,
      issParameterSupported: false,
      responseIss: ISSUER,
    });
    assert.ok(result.isErr());
    assert.match(result.error.message, /expected issuer was not recorded/i);
  });
});
