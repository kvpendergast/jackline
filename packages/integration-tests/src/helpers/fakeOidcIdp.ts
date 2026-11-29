import {
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** Identity the fake IdP will assert on the next login (attacker-controlled). */
export type FakeIdentity = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
};

export type FakeOidcIdp = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Identity asserted by the next /authorize call. */
  setIdentity: (identity: FakeIdentity) => void;
  /** Mint a signed ID token directly (for ID-token sign-in tests). */
  signIdToken: (identity: FakeIdentity, nonce?: string) => string;
  stop: () => Promise<void>;
};

type IssuedCode = { identity: FakeIdentity; nonce: string | undefined };

const b64url = (input: Buffer | string) =>
  Buffer.from(input).toString("base64url");

/**
 * Minimal OpenID Provider for SSO integration tests: discovery, JWKS,
 * authorize (auto-consent), token (RS256 id_token) and userinfo. It asserts
 * whatever identity the test sets, including `email_verified: true` for an
 * address it does not own, like a hostile tenant IdP would.
 */
export async function startFakeOidcIdp(label: string): Promise<FakeOidcIdp> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const kid = `${label}-${randomBytes(4).toString("hex")}`;
  const clientId = `client-${label}`;
  const clientSecret = randomBytes(24).toString("base64url");
  let identity: FakeIdentity | undefined;
  const codes = new Map<string, IssuedCode>();
  const accessTokens = new Map<string, FakeIdentity>();
  let issuer = "";

  const signJwt = (key: KeyObject, claims: Record<string, unknown>) => {
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const payload = b64url(JSON.stringify(claims));
    const signature = sign(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      key,
    ).toString("base64url");
    return `${header}.${payload}.${signature}`;
  };

  const signIdToken = (who: FakeIdentity, nonce?: string) => {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(privateKey, {
      iss: issuer,
      aud: clientId,
      sub: who.sub,
      email: who.email,
      email_verified: who.emailVerified,
      name: who.name ?? "SSO User",
      iat: now,
      exp: now + 300,
      ...(nonce ? { nonce } : {}),
    });
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === "/.well-known/openid-configuration") {
      json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: [
          "client_secret_basic",
          "client_secret_post",
        ],
        code_challenge_methods_supported: ["S256"],
      });
      return;
    }

    if (url.pathname === "/jwks") {
      const jwk = publicKey.export({ format: "jwk" });
      json(200, { keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] });
      return;
    }

    if (url.pathname === "/authorize") {
      const redirectUri = url.searchParams.get("redirect_uri");
      const state = url.searchParams.get("state");
      if (!redirectUri || !state || !identity) {
        json(400, { error: "invalid_request" });
        return;
      }
      const code = randomBytes(16).toString("base64url");
      codes.set(code, {
        identity,
        nonce: url.searchParams.get("nonce") ?? undefined,
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      target.searchParams.set("state", state);
      target.searchParams.set("iss", issuer);
      res.writeHead(302, { location: target.toString() });
      res.end();
      return;
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const issued = codes.get(form.get("code") ?? "");
      if (!issued) {
        json(400, { error: "invalid_grant" });
        return;
      }
      codes.delete(form.get("code") ?? "");
      const accessToken = randomBytes(16).toString("base64url");
      accessTokens.set(accessToken, issued.identity);
      json(200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 300,
        scope: "openid profile email",
        id_token: signIdToken(issued.identity, issued.nonce),
      });
      return;
    }

    if (url.pathname === "/userinfo") {
      const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const who = accessTokens.get(token);
      if (!who) {
        json(401, { error: "invalid_token" });
        return;
      }
      json(200, {
        sub: who.sub,
        email: who.email,
        email_verified: who.emailVerified,
        name: who.name ?? "SSO User",
      });
      return;
    }

    json(404, { error: "not_found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  issuer = `http://127.0.0.1:${port}`;

  return {
    issuer,
    clientId,
    clientSecret,
    setIdentity: (next) => {
      identity = next;
    },
    signIdToken,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
