import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { describe, it } from "node:test";
import pino from "pino";
import {
  GOOGLE_TOKENINFO_URL,
  isGoogleTokenEndpoint,
  logGoogleTokenInfo,
  summarizeTokenInfo,
} from "./tokenInfoDebug.js";

const TOKEN = "ya29.test-access-token-DO-NOT-LOG";
const STORED = "you@example.com";

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  return { log: pino({ level: "debug" }, stream), lines };
}

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const impl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(body), { status });
  };
  return { impl, calls };
}

const googleInfo = {
  aud: "client-123.apps.googleusercontent.com",
  azp: "client-123.apps.googleusercontent.com",
  scope: "https://www.googleapis.com/auth/gmail.readonly openid",
  expires_in: "3599",
  email: "You@Example.com",
  email_verified: "true",
};

describe("isGoogleTokenEndpoint", () => {
  it("accepts only Google's https token hosts", () => {
    assert.equal(isGoogleTokenEndpoint("https://oauth2.googleapis.com/token"), true);
    assert.equal(isGoogleTokenEndpoint("https://accounts.google.com/o/oauth2/token"), true);
    assert.equal(isGoogleTokenEndpoint("http://oauth2.googleapis.com/token"), false);
    assert.equal(isGoogleTokenEndpoint("https://oauth2.googleapis.com.evil.example/token"), false);
    assert.equal(isGoogleTokenEndpoint("https://auth.example.com/token"), false);
    assert.equal(isGoogleTokenEndpoint(null), false);
  });
});

describe("summarizeTokenInfo", () => {
  it("keeps client id, scopes and expiry; reduces the email to domain + match", () => {
    const s = summarizeTokenInfo(googleInfo, STORED);
    assert.deepEqual(s, {
      aud: googleInfo.aud,
      azp: googleInfo.azp,
      scopes: ["https://www.googleapis.com/auth/gmail.readonly", "openid"],
      expiresIn: 3599,
      emailVerified: true,
      emailDomain: "example.com",
      emailMatchesAccount: true,
    });
    assert.equal(summarizeTokenInfo(googleInfo, "other@example.com").emailMatchesAccount, false);
    assert.equal(summarizeTokenInfo({}, STORED).emailMatchesAccount, null);
  });
});

describe("logGoogleTokenInfo", () => {
  it("does nothing when the flag is off", async () => {
    const { log, lines } = captureLogger();
    const f = fakeFetch(200, googleInfo);
    await logGoogleTokenInfo({
      log,
      enabled: false,
      tokenUrl: "https://oauth2.googleapis.com/token",
      accessToken: TOKEN,
      loadStoredEmail: async () => STORED,
      context: { serverId: "srv-1" },
      fetchImpl: f.impl,
    });
    assert.equal(f.calls.length, 0);
    assert.equal(lines.length, 0);
  });

  it("does nothing for non-Google token endpoints", async () => {
    const { log } = captureLogger();
    const f = fakeFetch(200, googleInfo);
    await logGoogleTokenInfo({
      log,
      enabled: true,
      tokenUrl: "https://auth.example.com/token",
      accessToken: TOKEN,
      loadStoredEmail: async () => STORED,
      context: {},
      fetchImpl: f.impl,
    });
    assert.equal(f.calls.length, 0);
  });

  it("POSTs the token in the body and never logs the token or the email", async () => {
    const { log, lines } = captureLogger();
    const f = fakeFetch(200, googleInfo);
    await logGoogleTokenInfo({
      log,
      enabled: true,
      tokenUrl: "https://oauth2.googleapis.com/token",
      accessToken: TOKEN,
      loadStoredEmail: async () => STORED,
      context: { serverId: "srv-1", secretId: "sec-1", attempt: 2 },
      fetchImpl: f.impl,
    });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0]?.url, GOOGLE_TOKENINFO_URL, "token never in the URL");
    assert.equal(f.calls[0]?.init?.method, "POST");
    assert.equal(String(f.calls[0]?.init?.body), new URLSearchParams({ access_token: TOKEN }).toString());

    const out = lines.join("\n");
    assert.equal(lines.length, 1);
    assert.equal(out.includes(TOKEN), false);
    assert.equal(out.includes("test-access-token"), false);
    assert.equal(out.toLowerCase().includes("you@example.com"), false);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(entry["serverId"], "srv-1");
    assert.equal(entry["attempt"], 2);
    const info = entry["tokeninfo"] as Record<string, unknown>;
    assert.equal(info["azp"], googleInfo.azp);
    assert.equal(info["emailDomain"], "example.com");
    assert.equal(info["emailMatchesAccount"], true);
  });

  it("logs Google's rejection without the token, and survives fetch errors", async () => {
    const { log, lines } = captureLogger();
    await logGoogleTokenInfo({
      log,
      enabled: true,
      tokenUrl: "https://oauth2.googleapis.com/token",
      accessToken: TOKEN,
      loadStoredEmail: async () => STORED,
      context: {},
      fetchImpl: fakeFetch(400, {
        error: "invalid_token",
        error_description: `Invalid Value ${TOKEN}`,
      }).impl,
    });
    await logGoogleTokenInfo({
      log,
      enabled: true,
      tokenUrl: "https://oauth2.googleapis.com/token",
      accessToken: TOKEN,
      loadStoredEmail: async () => STORED,
      context: {},
      fetchImpl: async () => {
        throw new Error(`network down for ${TOKEN}`);
      },
    });
    const out = lines.join("\n");
    assert.equal(lines.length, 2);
    assert.match(out, /"tokeninfoStatus":400/);
    assert.match(out, /Invalid Value/);
    assert.equal(out.includes(TOKEN), false);
    assert.equal(out.includes("test-access-token"), false);
  });
});
