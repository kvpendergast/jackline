import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideTenantSsoAccountCreate,
  emailsCreatedInRequest,
  isTenantSsoProviderId,
  recordUserCreatedInRequest,
  TENANT_SSO_LINK_REFUSED_CODE,
} from "./tenantSsoLinkGuard.js";

const TENANT_PROVIDER = "oidc-7f1c2a9e-0000-4000-8000-000000000001";

describe("isTenantSsoProviderId", () => {
  it("matches per-tenant OIDC providers only", () => {
    assert.equal(isTenantSsoProviderId(TENANT_PROVIDER), true);
    assert.equal(isTenantSsoProviderId("oidc-env"), false);
    assert.equal(isTenantSsoProviderId("google"), false);
    assert.equal(isTenantSsoProviderId("credential"), false);
  });
});

describe("decideTenantSsoAccountCreate", () => {
  const created = new Set(["new-user@acme.example"]);

  it("allows non-tenant providers unconditionally", () => {
    for (const providerId of ["google", "credential", "oidc-env"]) {
      const result = decideTenantSsoAccountCreate({
        providerId,
        targetUserEmail: "someone@example.com",
        emailsCreatedThisRequest: null,
      });
      assert.equal(result.isOk(), true, providerId);
    }
  });

  it("allows a tenant SSO account for a user created in this request", () => {
    const result = decideTenantSsoAccountCreate({
      providerId: TENANT_PROVIDER,
      targetUserEmail: "New-User@acme.example",
      emailsCreatedThisRequest: created,
    });
    assert.equal(result.isOk(), true);
  });

  it("refuses linking a tenant SSO account onto a pre-existing user", () => {
    const result = decideTenantSsoAccountCreate({
      providerId: TENANT_PROVIDER,
      targetUserEmail: "victim@example.com",
      emailsCreatedThisRequest: created,
    });
    assert.equal(result.isErr(), true);
    assert.equal(result._unsafeUnwrapErr().reason, "user_predates_sign_in");
    assert.equal(result._unsafeUnwrapErr().code, TENANT_SSO_LINK_REFUSED_CODE);
    assert.doesNotMatch(result._unsafeUnwrapErr().message, /victim/);
  });

  it("fails closed without a request context or target user", () => {
    assert.equal(
      decideTenantSsoAccountCreate({
        providerId: TENANT_PROVIDER,
        targetUserEmail: "new-user@acme.example",
        emailsCreatedThisRequest: null,
      })._unsafeUnwrapErr().reason,
      "no_request_context",
    );
    assert.equal(
      decideTenantSsoAccountCreate({
        providerId: TENANT_PROVIDER,
        targetUserEmail: null,
        emailsCreatedThisRequest: created,
      })._unsafeUnwrapErr().reason,
      "user_not_found",
    );
  });
});

describe("request-scoped created-user tracking", () => {
  it("records lowercase emails per request context", () => {
    const requestA = {};
    const requestB = {};
    recordUserCreatedInRequest(requestA, "Alice@Acme.Example");
    assert.deepEqual([...(emailsCreatedInRequest(requestA) ?? [])], [
      "alice@acme.example",
    ]);
    assert.equal(emailsCreatedInRequest(requestB)?.size, 0);
    assert.equal(emailsCreatedInRequest(null), null);
  });
});
