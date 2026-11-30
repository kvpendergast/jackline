import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { and, count, eq } from "drizzle-orm";
import { account, db, session, user } from "@jackline/db";
import type { ApiClient } from "./helpers/client.js";
import { createApiClient } from "./helpers/fixtures.js";
import {
  startFakeOidcIdp,
  type FakeIdentity,
  type FakeOidcIdp,
} from "./helpers/fakeOidcIdp.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Tenant SSO account linking (multi-tenant mode — the integration stack runs
 * JACKLINE_TENANCY=multi, where anyone can create an org and configure SSO).
 *
 * A tenant's IdP is controlled by that tenant's admin, so it must never be
 * able to sign in as, or attach itself to, a user that already exists — even
 * when it asserts `email_verified: true` for that user's address.
 */

const SESSION_COOKIE = "better-auth.session_token";
const REFUSED = "sso_account_not_linked";

type SsoTenant = {
  client: ApiClient;
  tenantId: string;
  providerId: string;
  idp: FakeOidcIdp;
};

type SsoAttempt = {
  ok: boolean;
  /** `?error=` on the redirect back to the app (null on success). */
  error: string | null;
  sessionCookie: string | null;
  /** User returned by get-session using only this browser's cookies. */
  sessionEmail: string | null;
};

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function createSsoTenant(label: string): Promise<SsoTenant> {
  const client = await createApiClient();
  const { tenantId } = await createAuthenticatedAdmin(client, label);
  const idp = await startFakeOidcIdp(label);
  await client.api("/api/v1/settings/sso", {
    method: "PATCH",
    tenantId,
    body: JSON.stringify({
      enabled: true,
      issuer: idp.issuer,
      clientId: idp.clientId,
      clientSecret: idp.clientSecret,
    }),
  });
  return { client, tenantId, providerId: `oidc-${tenantId}`, idp };
}

/** Fresh "browser": start SSO sign-in, follow the IdP, land on the callback. */
async function signInWithSso(
  tenant: SsoTenant,
  identity: FakeIdentity,
): Promise<SsoAttempt> {
  const { apiUrl, webOrigin } = tenant.client;
  const jar = new Map<string, string>();
  const keep = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const name = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      if (value === "" || /max-age=0/i.test(line)) jar.delete(name);
      else jar.set(name, value);
    }
  };
  const cookieHeader = () =>
    [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");

  tenant.idp.setIdentity(identity);

  const start = await fetch(`${apiUrl}/api/auth/sign-in/social`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Accept: "application/json",
      Origin: webOrigin,
    },
    body: JSON.stringify({
      provider: tenant.providerId,
      callbackURL: `${webOrigin}/auth/complete`,
      errorCallbackURL: `${webOrigin}/login`,
    }),
  });
  keep(start);
  assert.equal(start.status, 200, `sign-in/social: ${await start.clone().text()}`);
  const { url } = (await start.json()) as { url: string };

  const authorize = await fetch(url, { redirect: "manual" });
  assert.equal(authorize.status, 302, "IdP authorize should redirect back");
  const callbackUrl = authorize.headers.get("location") ?? "";
  assert.ok(callbackUrl.startsWith(`${apiUrl}/api/auth/callback/`));

  const callback = await fetch(callbackUrl, {
    redirect: "manual",
    headers: { Cookie: cookieHeader(), Origin: webOrigin },
  });
  keep(callback);
  assert.equal(callback.status, 302, "callback should redirect to the app");
  const landing = new URL(callback.headers.get("location") ?? "", webOrigin);
  const error = landing.searchParams.get("error");

  const sessionRes = await fetch(`${apiUrl}/api/auth/get-session`, {
    headers: { Cookie: cookieHeader(), Accept: "application/json" },
  });
  const sessionBody = (await sessionRes.json()) as {
    user?: { email?: string };
  } | null;

  return {
    ok: error == null && landing.pathname === "/auth/complete",
    error,
    sessionCookie: jar.get(SESSION_COOKIE) ?? null,
    sessionEmail: sessionBody?.user?.email ?? null,
  };
}

async function userByEmail(email: string) {
  const [row] = await db
    .select()
    .from(user)
    .where(eq(user.email, email.toLowerCase()));
  return row;
}

async function accountsFor(userId: string) {
  return db
    .select({
      providerId: account.providerId,
      accountId: account.accountId,
    })
    .from(account)
    .where(eq(account.userId, userId))
    .orderBy(account.providerId);
}

async function sessionCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(session)
    .where(eq(session.userId, userId));
  return row?.value ?? 0;
}

async function providerAccountCount(providerId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(account)
    .where(eq(account.providerId, providerId));
  return row?.value ?? 0;
}

describe("tenant SSO account linking", () => {
  let tenantA: SsoTenant;
  let attacker: SsoTenant;

  before(async () => {
    tenantA = await createSsoTenant(`sso-a-${unique()}`);
    attacker = await createSsoTenant(`sso-b-${unique()}`);
  });

  after(async () => {
    await tenantA?.idp.stop();
    await attacker?.idp.stop();
  });

  it("refuses to link a tenant IdP onto an existing password user", async () => {
    // Victim: an org admin who signed up with email + password (verified).
    const victimClient = await createApiClient();
    const { email: victimEmail } = await createAuthenticatedAdmin(
      victimClient,
      `victim-${unique()}`,
    );
    const victim = await userByEmail(victimEmail);
    assert.ok(victim);
    const accountsBefore = await accountsFor(victim.id);
    const sessionsBefore = await sessionCount(victim.id);
    assert.deepEqual(
      accountsBefore.map((a) => a.providerId),
      ["credential"],
    );

    const attempt = await signInWithSso(attacker, {
      sub: `attacker-${unique()}`,
      email: victimEmail,
      emailVerified: true,
    });

    assert.equal(attempt.ok, false);
    assert.equal(attempt.error, REFUSED);
    assert.equal(attempt.sessionCookie, null, "no session cookie issued");
    assert.equal(attempt.sessionEmail, null, "not signed in as the victim");
    assert.deepEqual(await accountsFor(victim.id), accountsBefore);
    assert.equal(await sessionCount(victim.id), sessionsBefore);
    assert.equal(await providerAccountCount(attacker.providerId), 0);
    // The victim's user row is untouched.
    const after = await userByEmail(victimEmail);
    assert.equal(after?.id, victim.id);
    assert.equal(after?.name, victim.name);
  });

  it("refuses an existing user even when the email differs only by case", async () => {
    const victimClient = await createApiClient();
    const { email: victimEmail } = await createAuthenticatedAdmin(
      victimClient,
      `victim-case-${unique()}`,
    );
    const victim = await userByEmail(victimEmail);
    assert.ok(victim);
    const accountsBefore = await accountsFor(victim.id);

    const attempt = await signInWithSso(attacker, {
      sub: `attacker-case-${unique()}`,
      email: victimEmail.toUpperCase(),
      emailVerified: true,
    });

    assert.equal(attempt.ok, false);
    assert.equal(attempt.error, REFUSED);
    assert.equal(attempt.sessionEmail, null);
    assert.deepEqual(await accountsFor(victim.id), accountsBefore);
  });

  it("creates a brand-new user on first tenant SSO sign-in", async () => {
    const email = `new-${unique()}@acme.example`;
    const sub = `alice-${unique()}`;
    assert.equal(await userByEmail(email), undefined);

    const attempt = await signInWithSso(tenantA, {
      sub,
      email,
      emailVerified: true,
      name: "Alice Example",
    });

    assert.equal(attempt.error, null);
    assert.equal(attempt.ok, true);
    assert.ok(attempt.sessionCookie, "session cookie issued");
    assert.equal(attempt.sessionEmail, email);

    const created = await userByEmail(email);
    assert.ok(created);
    assert.equal(created.emailVerified, true);
    assert.deepEqual(await accountsFor(created.id), [
      { providerId: tenantA.providerId, accountId: sub },
    ]);
    assert.equal(await sessionCount(created.id), 1);
  });

  it("signs a returning SSO user back in through the same provider", async () => {
    const email = `returning-${unique()}@acme.example`;
    const sub = `bob-${unique()}`;
    const first = await signInWithSso(tenantA, { sub, email, emailVerified: true });
    assert.equal(first.ok, true);
    const created = await userByEmail(email);
    assert.ok(created);

    const second = await signInWithSso(tenantA, { sub, email, emailVerified: true });

    assert.equal(second.error, null);
    assert.equal(second.ok, true);
    assert.equal(second.sessionEmail, email);
    const again = await userByEmail(email);
    assert.equal(again?.id, created.id, "same user, not a duplicate");
    assert.deepEqual(await accountsFor(created.id), [
      { providerId: tenantA.providerId, accountId: sub },
    ]);
    assert.equal(await sessionCount(created.id), 2);
  });

  it("does not let tenant B's IdP take over a user linked to tenant A's SSO", async () => {
    const email = `linked-a-${unique()}@acme.example`;
    const sub = `carol-${unique()}`;
    const onboard = await signInWithSso(tenantA, { sub, email, emailVerified: true });
    assert.equal(onboard.ok, true);
    const carol = await userByEmail(email);
    assert.ok(carol);
    const sessionsBefore = await sessionCount(carol.id);

    // Same address, and even the same subject, from a different tenant's IdP.
    for (const attackerSub of [`attacker-${unique()}`, sub]) {
      const attempt = await signInWithSso(attacker, {
        sub: attackerSub,
        email,
        emailVerified: true,
      });
      assert.equal(attempt.ok, false);
      assert.equal(attempt.error, REFUSED);
      assert.equal(attempt.sessionEmail, null);
    }

    assert.deepEqual(await accountsFor(carol.id), [
      { providerId: tenantA.providerId, accountId: sub },
    ]);
    assert.equal(await sessionCount(carol.id), sessionsBefore);
    const [{ value: attackerRows } = { value: 0 }] = await db
      .select({ value: count() })
      .from(account)
      .where(
        and(
          eq(account.providerId, attacker.providerId),
          eq(account.userId, carol.id),
        ),
      );
    assert.equal(attackerRows, 0);
  });

  it("refuses an existing user even when the IdP says the email is unverified", async () => {
    const victimClient = await createApiClient();
    const { email: victimEmail } = await createAuthenticatedAdmin(
      victimClient,
      `victim-unverified-${unique()}`,
    );
    const victim = await userByEmail(victimEmail);
    assert.ok(victim);
    const accountsBefore = await accountsFor(victim.id);

    const attempt = await signInWithSso(attacker, {
      sub: `attacker-unverified-${unique()}`,
      email: victimEmail,
      emailVerified: false,
    });

    assert.equal(attempt.ok, false);
    assert.equal(attempt.sessionEmail, null);
    assert.deepEqual(await accountsFor(victim.id), accountsBefore);
  });

  it("refuses direct ID-token sign-in onto an existing user", async () => {
    const victimClient = await createApiClient();
    const { email: victimEmail } = await createAuthenticatedAdmin(
      victimClient,
      `victim-idtoken-${unique()}`,
    );
    const victim = await userByEmail(victimEmail);
    assert.ok(victim);
    const accountsBefore = await accountsFor(victim.id);
    const sessionsBefore = await sessionCount(victim.id);

    const nonce = `nonce-${unique()}`;
    const token = attacker.idp.signIdToken(
      { sub: `attacker-idt-${unique()}`, email: victimEmail, emailVerified: true },
      nonce,
    );
    const res = await fetch(`${attacker.client.apiUrl}/api/auth/sign-in/social`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Accept: "application/json",
        Origin: attacker.client.webOrigin,
      },
      body: JSON.stringify({
        provider: attacker.providerId,
        idToken: { token, nonce },
      }),
    });
    const body = (await res.json()) as { code?: string } | null;

    assert.equal(res.ok, false);
    assert.equal(body?.code, REFUSED, `unexpected response ${JSON.stringify(body)}`);
    assert.equal(
      res.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=`) && !/max-age=0/i.test(c)),
      false,
    );
    assert.deepEqual(await accountsFor(victim.id), accountsBefore);
    assert.equal(await sessionCount(victim.id), sessionsBefore);
  });

  it("still allows a brand-new user via direct ID-token sign-in", async () => {
    const email = `idt-new-${unique()}@acme.example`;
    const sub = `dana-${unique()}`;
    const nonce = `nonce-${unique()}`;
    const token = tenantA.idp.signIdToken({ sub, email, emailVerified: true }, nonce);
    const res = await fetch(`${tenantA.client.apiUrl}/api/auth/sign-in/social`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Accept: "application/json",
        Origin: tenantA.client.webOrigin,
      },
      body: JSON.stringify({
        provider: tenantA.providerId,
        idToken: { token, nonce },
      }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    const created = await userByEmail(email);
    assert.ok(created);
    assert.deepEqual(await accountsFor(created.id), [
      { providerId: tenantA.providerId, accountId: sub },
    ]);
  });
});
