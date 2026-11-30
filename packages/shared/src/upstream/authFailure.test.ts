import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyUpstreamAuthFailure,
  sanitizeUpstreamErrorDetail,
  UpstreamTokenRejectedError,
  upstreamHttpStatusFromError,
} from "./authFailure.js";

const GOOGLE_401 =
  "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.";

describe("sanitizeUpstreamErrorDetail", () => {
  it("redacts bearer values, Google tokens, JWTs and emails", () => {
    const out = sanitizeUpstreamErrorDetail(
      'Authorization: Bearer ya29.a0AbCdEf-123 failed for you@example.com; ' +
        'id eyJhbGciOi.eyJzdWIiOiIx.sig; {"access_token":"secret-at"} refresh_token=1//0abcdefghijkl&x=1',
    );
    assert.equal(out.includes("ya29"), false);
    assert.equal(out.includes("a0AbCdEf"), false);
    assert.equal(out.includes("you@example.com"), false);
    assert.equal(out.includes("eyJhbGciOi"), false);
    assert.equal(out.includes("secret-at"), false);
    assert.equal(out.includes("1//0abcdefghijkl"), false);
    assert.match(out, /Bearer \[redacted\]/);
    assert.match(out, /\[email\]/);
  });

  it("keeps Google's message intact and truncates long bodies", () => {
    assert.equal(sanitizeUpstreamErrorDetail(GOOGLE_401), GOOGLE_401);
    const long = sanitizeUpstreamErrorDetail("x".repeat(1000), 50);
    assert.equal(long.length, 50);
    assert.ok(long.endsWith("…"));
  });
});

describe("upstreamHttpStatusFromError", () => {
  it("reads the SDK error code, JSON bodies and Google status names", () => {
    assert.equal(upstreamHttpStatusFromError({ code: 401, message: "x" }), 401);
    assert.equal(
      upstreamHttpStatusFromError('{"error":{"code":403,"status":"PERMISSION_DENIED"}}'),
      403,
    );
    assert.equal(upstreamHttpStatusFromError(GOOGLE_401), 401);
    assert.equal(
      upstreamHttpStatusFromError(new Error("Error POSTing to endpoint (HTTP 403): denied")),
      403,
    );
    assert.equal(upstreamHttpStatusFromError("Request had insufficient authentication scopes."), 403);
    assert.equal(upstreamHttpStatusFromError("boom"), null);
  });
});

describe("classifyUpstreamAuthFailure", () => {
  it("separates 401 rejections from 403 policy refusals", () => {
    assert.equal(classifyUpstreamAuthFailure({ status: 401, message: "" }), "unauthenticated");
    assert.equal(classifyUpstreamAuthFailure({ status: 403, message: "" }), "forbidden");
    assert.equal(
      classifyUpstreamAuthFailure({ status: null, message: GOOGLE_401 }),
      "unauthenticated",
    );
    assert.equal(
      classifyUpstreamAuthFailure({ status: null, message: "PERMISSION_DENIED: admin policy" }),
      "forbidden",
    );
    assert.equal(classifyUpstreamAuthFailure({ status: 500, message: "boom" }), null);
  });
});

describe("UpstreamTokenRejectedError", () => {
  it("surfaces the upstream's sanitized message instead of 'expired or revoked'", () => {
    const e = new UpstreamTokenRejectedError({
      webOrigin: "https://jackline.example.com",
      serverId: "srv-1",
      serverName: "Gmail",
      upstreamStatus: 401,
      upstreamDetail: `Upstream tool returned error: ${GOOGLE_401} Bearer ya29.leaked`,
    });
    assert.match(e.message, /Gmail rejected a freshly refreshed OAuth token \(upstream 401: /);
    assert.match(e.message, /Request had invalid authentication credentials/);
    assert.match(e.message, /my-access\?server=srv-1/);
    assert.equal(e.message.includes("expired or was revoked"), false);
    assert.equal(e.message.includes("ya29"), false);
    assert.equal(e.upstreamStatus, 401);
    assert.equal(e.code, "FORBIDDEN");
  });
});
