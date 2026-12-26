import { and, eq, isNull, lt } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import { auth } from "@jackline/auth";
import {
  clients,
  db,
  oauthStates,
  secrets,
  servers,
} from "@jackline/db";
import {
  BadRequestError,
  buildOAuthAuthorizeUrl,
  createOAuthState,
  createPkcePair,
  encodeOAuthSecretValue,
  exchangeAuthorizationCode,
  GOOGLE_USERINFO_URL,
  identityFromIdToken,
  identityFromUserInfo,
  isGoogleAuthorizeUrl,
  scopesWithOpenIdEmail,
  type OAuthAccountIdentity,
  type OAuthAccountMode,
  ForbiddenError,
  getConfig,
  getConnectorPreset,
  JacklineError,
  NotFoundError,
  connectorOAuthRegistrationUrl,
  connectorUsesPublicOAuthClient,
  OAUTH_CLIENT_SECRET_KIND,
  oauthCallbackUrl,
  publicApiBaseUrl,
  registerDynamicOAuthClient,
  SetupError,
  UnauthorizedError,
  validateAuthorizationResponseIss,
  type StartOauthResult,
} from "@jackline/shared";
import { safeFetch } from "../../lib/http/safeFetch.js";
import { connectAuthorizeQuery } from "./connectAuthorize.js";
import { recordExpectedIssuer } from "./recordIssuer.js";
import { originsFromRedirectUris, validateReturnTo } from "./returnTo.js";
import { getSecretBox, secretAad } from "../../lib/secrets/secretBox.js";
import { persistOAuthAccount } from "./persistAccount.js";
import {
  resolveServerOAuthClientForRow,
  type ServerOAuthClientResolution,
} from "../oauthApps/credentials.js";

const STATE_TTL_MS = 15 * 60 * 1000;

/** Per-server override first, then the catalog preset. */
function effectiveRegistrationUrl(
  server: typeof servers.$inferSelect,
): string | null {
  return (
    server.oauthRegistrationUrl?.trim() ||
    connectorOAuthRegistrationUrl(server.connectorKey)
  );
}

function effectiveResource(
  server: typeof servers.$inferSelect,
): string | undefined {
  const preset =
    server.connectorKey != null
      ? getConnectorPreset(server.connectorKey)
      : undefined;
  return server.oauthResource?.trim() || preset?.oauthResource || undefined;
}

/** Public PKCE client: catalog flag, or any server with a registration URL. */
function isPublicClient(server: typeof servers.$inferSelect): boolean {
  return (
    connectorUsesPublicOAuthClient(server.connectorKey) ||
    Boolean(server.oauthRegistrationUrl?.trim())
  );
}

async function loadOauthClientSecret(
  tenantId: string,
  serverId: string,
): Promise<Result<string, JacklineError>> {
  const [row] = await db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.tenantId, tenantId),
        eq(secrets.serverId, serverId),
        eq(secrets.kind, OAUTH_CLIENT_SECRET_KIND),
        isNull(secrets.userId),
        isNull(secrets.connectionId),
      ),
    )
    .limit(1);

  if (!row) {
    return err(
      new BadRequestError(
        "OAuth app client secret is not configured for this server",
      ),
    );
  }

  const boxResult = getSecretBox();
  if (boxResult.isErr()) return err(boxResult.error);

  const aad = secretAad({
    tenantId,
    kind: OAUTH_CLIENT_SECRET_KIND,
    serverId,
    userId: null,
    connectionId: null,
  });

  const decrypted = boxResult.value.decrypt(
    {
      ciphertext: row.ciphertext,
      nonce: row.nonce,
      keyVersion: row.keyVersion,
    },
    aad,
  );
  if (decrypted.isErr()) return err(decrypted.error);

  return ok(new TextDecoder().decode(decrypted.value));
}

async function ensureOauthClientId(
  log: Logger,
  server: typeof servers.$inferSelect,
  redirectUri: string,
  client: ServerOAuthClientResolution,
): Promise<Result<string, JacklineError>> {
  // Linked shared app: its client id always wins (no dynamic registration).
  if (client.resolved.source === "app") {
    return ok(client.resolved.clientId);
  }
  if (server.oauthClientId?.trim()) {
    return ok(server.oauthClientId.trim());
  }

  const registrationUrl = effectiveRegistrationUrl(server);
  if (!registrationUrl) {
    return err(
      new BadRequestError(
        "OAuth Connect is not configured. Ask an admin to set authorize URL, token URL, and client id on the server.",
      ),
    );
  }

  const registered = await registerDynamicOAuthClient({
    registrationUrl,
    clientName: `Jackline (${server.name})`,
    redirectUris: [redirectUri],
    applicationType: "web",
    scopes: server.oauthScopes,
    tokenEndpointAuthMethod: "none",
    // Custom URLs are admin-supplied → SSRF-guard; catalog URLs are trusted.
    ...(server.oauthRegistrationUrl?.trim() ? { fetch: safeFetch } : {}),
  });
  if (registered.isErr()) return err(registered.error);

  const [updated] = await db
    .update(servers)
    .set({
      oauthClientId: registered.value.clientId,
      updatedAt: new Date(),
    })
    .where(
      and(eq(servers.id, server.id), eq(servers.tenantId, server.tenantId)),
    )
    .returning({ oauthClientId: servers.oauthClientId });

  if (!updated?.oauthClientId) {
    return err(new SetupError("Failed to persist dynamically registered client id"));
  }

  log.info(
    {
      tenantId: server.tenantId,
      serverId: server.id,
      registrationUrl,
    },
    "Oauth.services.dynamicRegister",
  );

  return ok(updated.oauthClientId);
}

async function startConnect(
  log: Logger,
  tenantId: string,
  userId: string,
  serverId: string,
  options?: {
    returnTo?: string;
    mode?: OAuthAccountMode;
    accountId?: string;
    expectedEmail?: string;
    label?: string;
  },
): Promise<Result<StartOauthResult, JacklineError>> {
  const config = getConfig();
  if (config.isErr()) return err(config.error);

  const mode: OAuthAccountMode = options?.mode ?? "connect";
  if (mode === "reconnect" && !options?.accountId) {
    return err(new BadRequestError("Reconnect requires an account id."));
  }

  const returnTo = await resolveReturnTo(options?.returnTo, config.value.WEB_ORIGIN);

  const [server] = await db
    .select()
    .from(servers)
    .where(and(eq(servers.id, serverId), eq(servers.tenantId, tenantId)))
    .limit(1);

  if (!server) {
    return err(new NotFoundError("Server not found"));
  }

  if (server.authMethod !== "oauth") {
    return err(
      new BadRequestError("This server does not use OAuth authentication"),
    );
  }

  if (server.credentialMode === "shared") {
    return err(
      new ForbiddenError(
        "This server uses a shared org credential. Members cannot connect a personal account.",
      ),
    );
  }

  const clientResult = await resolveServerOAuthClientForRow(server);
  if (clientResult.isErr()) return err(clientResult.error);
  const client = clientResult.value;
  const oauthAuthorizeUrl = client.resolved.authorizeUrl;

  if (!oauthAuthorizeUrl || !client.resolved.tokenUrl) {
    return err(
      new BadRequestError(
        "OAuth Connect is not configured. Ask an admin to set authorize URL and token URL on the server.",
      ),
    );
  }

  if (client.resolved.source === "server") {
    // Unchanged per-server behavior.
    const publicClient = isPublicClient(server);
    const registrationUrl = effectiveRegistrationUrl(server);
    if (!server.oauthClientId && !registrationUrl) {
      return err(
        new BadRequestError(
          "OAuth Connect is not configured. Ask an admin to set authorize URL, token URL, and client id on the server.",
        ),
      );
    }

    if (!publicClient) {
      const clientSecret = await loadOauthClientSecret(tenantId, serverId);
      if (clientSecret.isErr()) return err(clientSecret.error);
    }
  }

  await db
    .delete(oauthStates)
    .where(lt(oauthStates.expiresAt, new Date()));

  const state = createOAuthState();
  const pkce = await createPkcePair();
  const redirectUri = oauthCallbackUrl(publicApiBaseUrl(config.value));

  const clientIdResult = await ensureOauthClientId(
    log,
    server,
    redirectUri,
    client,
  );
  if (clientIdResult.isErr()) return err(clientIdResult.error);
  const clientId = clientIdResult.value;

  // MCP / RFC 9207: record the validated AS issuer with PKCE before redirect.
  const recordedIssuer = await recordExpectedIssuer({
    kind: server.kind,
    baseUrl: server.baseUrl,
    authorizeUrl: oauthAuthorizeUrl,
    fetch: safeFetch,
  });

  await db.insert(oauthStates).values({
    state,
    codeVerifier: pkce.codeVerifier,
    tenantId,
    userId,
    serverId,
    mode,
    expectedEmail: options?.expectedEmail?.trim().toLowerCase() || null,
    requestedLabel: options?.label?.trim() || null,
    upstreamAccountId: mode === "reconnect" ? (options?.accountId ?? null) : null,
    returnTo,
    expectedIssuer: recordedIssuer.expectedIssuer,
    issParameterSupported: recordedIssuer.issParameterSupported,
    expiresAt: new Date(Date.now() + STATE_TTL_MS),
  });

  const catalogPreset =
    server.connectorKey != null
      ? getConnectorPreset(server.connectorKey)
      : undefined;

  const { extraParams, scopes } = connectAuthorizeQuery({
    authorizeUrl: oauthAuthorizeUrl,
    catalogExtraParams: catalogPreset?.oauthAuthorizeExtraParams,
    oauthScopes: server.oauthScopes,
    resource: effectiveResource(server),
  });

  const authorizeUrl = buildOAuthAuthorizeUrl({
    authorizeUrl: oauthAuthorizeUrl,
    clientId,
    redirectUri,
    state,
    codeChallenge: pkce.codeChallenge,
    scopes,
    extraParams,
  });

  log.info(
    { tenantId, userId, serverId, oauthAppId: client.resolved.appId },
    "Oauth.services.startConnect",
  );
  return ok({ authorizeUrl, redirectUri });
}

/**
 * Allowed return origins: the web app, origins of registered OAuth client
 * redirect URIs (https), and optional OAUTH_RETURN_ALLOWED_ORIGINS (comma list).
 * Invalid values are dropped silently (default behavior: stay on Jackline).
 */
async function resolveReturnTo(
  raw: string | undefined,
  webOrigin: string,
): Promise<string | null> {
  if (!raw) return null;
  const rows = await db
    .select({ redirectUris: clients.redirectUris })
    .from(clients);
  const extra = (process.env["OAUTH_RETURN_ALLOWED_ORIGINS"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = [
    ...originsFromRedirectUris([webOrigin, ...extra]),
    ...originsFromRedirectUris(rows.flatMap((r) => r.redirectUris ?? [])),
  ];
  return validateReturnTo(raw, allowed);
}

async function handleCallback(
  log: Logger,
  input: {
    code: string | undefined;
    state: string | undefined;
    iss: string | undefined;
    error: string | undefined;
    errorDescription: string | undefined;
  },
): Promise<Result<{ redirectTo: string }, JacklineError>> {
  const config = getConfig();
  if (config.isErr()) return err(config.error);

  const webOrigin = config.value.WEB_ORIGIN.replace(/\/$/, "");

  if (!input.state) {
    return err(new BadRequestError("Missing code or state"));
  }

  const [pending] = await db
    .select()
    .from(oauthStates)
    .where(eq(oauthStates.state, input.state))
    .limit(1);

  if (!pending) {
    return err(new BadRequestError("Invalid or expired OAuth state"));
  }

  await db.delete(oauthStates).where(eq(oauthStates.id, pending.id));

  if (pending.expiresAt.getTime() < Date.now()) {
    return err(new BadRequestError("OAuth state expired — try Connect again"));
  }

  // RFC 9207 / MCP: validate `iss` before acting on the code or AS error.
  // On mismatch the client MUST NOT display error / error_description.
  const issCheck = validateAuthorizationResponseIss({
    recordedIssuer: pending.expectedIssuer,
    issParameterSupported: pending.issParameterSupported,
    responseIss: input.iss,
  });
  if (issCheck.isErr()) {
    log.warn(
      {
        tenantId: pending.tenantId,
        userId: pending.userId,
        serverId: pending.serverId,
      },
      "Oauth.services.handleCallback.issRejected",
    );
    return err(issCheck.error);
  }

  if (input.error) {
    return err(
      new BadRequestError(input.errorDescription || input.error),
    );
  }

  if (!input.code) {
    return err(new BadRequestError("Missing code or state"));
  }

  const [server] = await db
    .select()
    .from(servers)
    .where(
      and(
        eq(servers.id, pending.serverId),
        eq(servers.tenantId, pending.tenantId),
      ),
    )
    .limit(1);

  if (!server) {
    return err(new NotFoundError("Server OAuth configuration missing"));
  }

  const clientResult = await resolveServerOAuthClientForRow(server);
  if (clientResult.isErr()) return err(clientResult.error);
  const client = clientResult.value;
  const oauthTokenUrl = client.resolved.tokenUrl;
  const oauthClientId = client.resolved.clientId;
  if (!oauthTokenUrl || !oauthClientId) {
    return err(new NotFoundError("Server OAuth configuration missing"));
  }

  let clientSecretValue = "";
  if (client.resolved.source === "app") {
    clientSecretValue = client.appClientSecret ?? "";
  } else if (!isPublicClient(server)) {
    const clientSecret = await loadOauthClientSecret(
      pending.tenantId,
      pending.serverId,
    );
    if (clientSecret.isErr()) return err(clientSecret.error);
    clientSecretValue = clientSecret.value;
  }

  const resource = effectiveResource(server);

  const redirectUri = oauthCallbackUrl(publicApiBaseUrl(config.value));
  const tokens = await exchangeAuthorizationCode({
    tokenUrl: oauthTokenUrl,
    code: input.code,
    redirectUri,
    clientId: oauthClientId,
    ...(clientSecretValue ? { clientSecret: clientSecretValue } : {}),
    codeVerifier: pending.codeVerifier,
    ...(resource ? { resource } : {}),
  });
  if (tokens.isErr()) return err(tokens.error);

  const encoded = encodeOAuthSecretValue(
    tokens.value.refreshToken
      ? {
          mode: "refreshable" as const,
          accessToken: tokens.value.accessToken,
          refreshToken: tokens.value.refreshToken,
          tokenUrl: oauthTokenUrl,
          clientId: oauthClientId,
          ...(clientSecretValue ? { clientSecret: clientSecretValue } : {}),
          ...(server.oauthScopes || isGoogleAuthorizeUrl(client.resolved.authorizeUrl)
            ? {
                scopes: isGoogleAuthorizeUrl(client.resolved.authorizeUrl)
                  ? scopesWithOpenIdEmail(server.oauthScopes)
                  : server.oauthScopes!,
              }
            : {}),
          ...(resource ? { resource } : {}),
          ...(tokens.value.expiresAt
            ? { expiresAt: tokens.value.expiresAt }
            : {}),
        }
      : {
          mode: "access_token" as const,
          accessToken: tokens.value.accessToken,
          ...(tokens.value.expiresAt
            ? { expiresAt: tokens.value.expiresAt }
            : {}),
        },
  );
  if (encoded.isErr()) return err(encoded.error);

  const identity = await resolveAccountIdentity(
    tokens.value.accessToken,
    tokens.value.idToken,
    client.resolved.authorizeUrl,
  );
  const mode: OAuthAccountMode =
    pending.mode === "add" || pending.mode === "reconnect" ? pending.mode : "connect";
  const persisted = await persistOAuthAccount({
    tenantId: pending.tenantId,
    userId: pending.userId,
    serverId: pending.serverId,
    serverName: server.name,
    plaintext: encoded.value,
    mode,
    reconnectAccountId: pending.upstreamAccountId,
    expectedEmail: pending.expectedEmail,
    requestedLabel: pending.requestedLabel,
    identity,
  });
  if (persisted.isErr()) return err(persisted.error);

  log.info(
    {
      tenantId: pending.tenantId,
      userId: pending.userId,
      serverId: pending.serverId,
      accountId: persisted.value.accountId,
      status: persisted.value.status,
    },
    "Oauth.services.handleCallback",
  );

  const params = new URLSearchParams({
    server: pending.serverId,
    connected: "1",
    account_status: persisted.value.status,
    account_label: persisted.value.label,
  });
  if (persisted.value.email) params.set("account_email", persisted.value.email);
  const redirectTo = `${webOrigin}/my-access?${params.toString()}`;
  // Re-validate: the allowlist may have changed since Connect started.
  if (pending.returnTo) {
    const safe = await resolveReturnTo(pending.returnTo, config.value.WEB_ORIGIN);
    if (safe) return ok({ redirectTo: safe });
  }
  return ok({ redirectTo });
}

async function resolveAccountIdentity(
  accessToken: string,
  idToken: string | undefined,
  authorizeUrl: string | null,
): Promise<OAuthAccountIdentity> {
  const fromToken = identityFromIdToken(idToken);
  if (!isGoogleAuthorizeUrl(authorizeUrl) || (fromToken.email && fromToken.subject)) {
    return fromToken;
  }
  try {
    const res = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return fromToken;
    const info = identityFromUserInfo(await res.json());
    if (!info) return fromToken;
    return {
      email: fromToken.email ?? info.email,
      subject: fromToken.subject ?? info.subject,
    };
  } catch {
    return fromToken;
  }
}

/** Resolve session user for the public callback error pages (best-effort). */
async function requireSessionUser(
  headers: Headers,
): Promise<Result<{ userId: string }, JacklineError>> {
  const session = await auth.api.getSession({ headers });
  if (!session) {
    return err(new UnauthorizedError("No session"));
  }
  return ok({ userId: session.user.id });
}

export const oauthServices = {
  startConnect,
  handleCallback,
  requireSessionUser,
} as const;
