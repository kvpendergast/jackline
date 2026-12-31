import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { Logger } from "pino";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { UrlElicitationRequiredError } from "@modelcontextprotocol/sdk/types.js";
import { db, secrets, servers, upstreamAccounts, type Secret as SecretRow } from "@jackline/db";
import {
  BadRequestError,
  classifyOAuthRefreshFailure,
  connectMcpHttpClient,
  formatAccountList,
  type McpHttpSession,
  type UpstreamAccountRef,
  getConfig,
  isInvalidUpstreamTokenError,
  JacklineError,
  NotFoundError,
  NotImplementedError,
  parseUpstreamOAuthSecret,
  resolveStoredOAuthAccessToken,
  sanitizeUpstreamErrorDetail,
  upstreamHttpStatusFromError,
  UpstreamTokenRejectedError,
  upstreamCredentialFailure,
  upstreamSecretKind,
  type OAuthSecretLock,
  type UpstreamCredentialFailureError,
} from "@jackline/shared";
import {
  markSpanError,
  SpanKind,
  tracedFetch,
  withSpan,
} from "@jackline/observability";
import { otelConfig } from "../observability.js";
import { getSecretBox, secretAad } from "../secretBox.js";
import type { UpstreamAttemptAuth } from "./authRetry.js";
import { loadOAuthClientOverrideForServer } from "./oauthAppOverride.js";
import { callLegacyTool, listLegacyTools } from "./upstreamToolResult.js";
import { logGoogleTokenInfo } from "./tokenInfoDebug.js";
import { loadUpstreamAccountEmail } from "./upstreamAccounts.js";
import { recordServerNegotiatedProtocol } from "./protocolObservability.js";

export type UpstreamServerRow = {
  id: string;
  name: string;
  baseUrl: string;
  authMethod: "api_key" | "oauth" | "mtls";
  credentialMode: "shared" | "subject_required" | "either";
  kind: "mcp" | "api";
  status: string;
  connectorKey?: string | null;
};

function webOrigin(): string {
  const config = getConfig();
  return config.isOk() ? config.value.WEB_ORIGIN : "http://127.0.0.1:5173";
}

// TODO(upstream-auth-diagnostics): remove with tokenInfoDebug.ts.
function tokenInfoDebugEnabled(): boolean {
  const config = getConfig();
  return config.isOk() && config.value.JACKLINE_DEBUG_UPSTREAM_TOKENINFO;
}

export { isInvalidUpstreamTokenError };

function personalCredentialError(
  server: Pick<UpstreamServerRow, "id" | "name">,
  kind: "missing_personal" | "expired_personal",
): UpstreamCredentialFailureError {
  return upstreamCredentialFailure({
    webOrigin: webOrigin(),
    serverId: server.id,
    serverName: server.name,
    kind,
  });
}

function sharedCredentialError(
  server: Pick<UpstreamServerRow, "id" | "name">,
  kind: "missing_shared" | "expired_shared",
): UpstreamCredentialFailureError {
  return upstreamCredentialFailure({
    webOrigin: webOrigin(),
    serverId: server.id,
    serverName: server.name,
    kind,
  });
}

/**
 * Map a post-refresh upstream auth failure to personal vs shared reconnect.
 * Prefer personal elicitation unless the server is shared-only.
 */
export function upstreamExpiredCredentialError(
  server: Pick<UpstreamServerRow, "id" | "name" | "credentialMode">,
): UpstreamCredentialFailureError {
  if (server.credentialMode === "shared") {
    return sharedCredentialError(server, "expired_shared");
  }
  return personalCredentialError(server, "expired_personal");
}

/**
 * The upstream rejected a token Jackline had just refreshed successfully.
 * Not a reconnect case: surface the upstream's own (sanitized) message.
 */
export function upstreamTokenRejectedError(
  server: Pick<UpstreamServerRow, "id" | "name">,
  cause: unknown,
): UpstreamTokenRejectedError {
  const detail =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "";
  return new UpstreamTokenRejectedError({
    webOrigin: webOrigin(),
    serverId: server.id,
    serverName: server.name,
    upstreamStatus: upstreamHttpStatusFromError(cause),
    upstreamDetail: detail,
  });
}

/**
 * Raise MCP URL elicitation so Cursor / other harnesses can open My Access.
 * Falls back to a plain Forbidden-style message when reconnect URL is missing.
 */
export function throwUpstreamUrlElicitation(
  error: UpstreamCredentialFailureError,
): never {
  if (!error.requiresUrlElicitation || !error.reconnectUrl) {
    throw error;
  }
  throw new UrlElicitationRequiredError(
    [
      {
        mode: "url",
        elicitationId: randomUUID(),
        url: error.reconnectUrl,
        message: error.message,
      },
    ],
    error.message,
  );
}

export type UpstreamAuthOptions = {
  forceRefresh?: boolean;
  /** Use this upstream account's token. */
  accountId?: string;
  /**
   * explicit: a tool call. Several accounts and no accountId is an error.
   * any: schema fetch / a caller that may use one valid token (prefers the default).
   */
  accountSelection?: "explicit" | "any";
};

async function loadPersonalSecrets(
  tenantId: string,
  serverId: string,
  userId: string,
  kind: string,
  accountId?: string,
) {
  const conditions = [
    eq(secrets.tenantId, tenantId),
    eq(secrets.serverId, serverId),
    eq(secrets.userId, userId),
    eq(secrets.kind, kind),
    isNull(secrets.connectionId),
  ];
  if (accountId) conditions.push(eq(secrets.upstreamAccountId, accountId));
  return db
    .select({
      secret: secrets,
      accountId: upstreamAccounts.id,
      label: upstreamAccounts.label,
      externalEmail: upstreamAccounts.externalEmail,
      isDefault: upstreamAccounts.isDefault,
    })
    .from(secrets)
    .leftJoin(upstreamAccounts, eq(upstreamAccounts.id, secrets.upstreamAccountId))
    .where(and(...conditions))
    .orderBy(
      sql`${upstreamAccounts.isDefault} desc nulls last`,
      desc(secrets.updatedAt),
    );
}

async function loadUpstreamSecret(
  log: Logger,
  tenantId: string,
  server: UpstreamServerRow,
  userId: string,
  options?: UpstreamAuthOptions,
): Promise<Result<SecretRow, JacklineError>> {
  const { id: serverId, authMethod, credentialMode } = server;

  if (authMethod === "mtls") {
    return err(new NotImplementedError("Upstream mTLS auth is not supported yet"));
  }

  const kind = upstreamSecretKind(authMethod);
  const selection = options?.accountSelection ?? "explicit";

  async function loadUserSecret() {
    const rows = await loadPersonalSecrets(
      tenantId,
      serverId,
      userId,
      kind,
      options?.accountId,
    );
    if (options?.accountId) {
      return rows[0]?.secret ?? null;
    }
    if (rows.length === 0) return null;
    if (rows.length === 1 || selection === "any") {
      return rows[0]?.secret ?? null;
    }
    const accounts: UpstreamAccountRef[] = rows.flatMap((row) =>
      row.accountId
        ? [
            {
              id: row.accountId,
              label: row.label ?? "Account",
              externalEmail: row.externalEmail,
              isDefault: row.isDefault ?? false,
            },
          ]
        : [],
    );
    return accounts;
  }

  async function loadServerSecret() {
    const [serverSecret] = await db
      .select()
      .from(secrets)
      .where(
        and(
          eq(secrets.tenantId, tenantId),
          eq(secrets.serverId, serverId),
          eq(secrets.kind, kind),
          isNull(secrets.userId),
          isNull(secrets.connectionId),
        ),
      )
      .limit(1);
    return serverSecret ?? null;
  }

  if (credentialMode === "shared") {
    const serverSecret = await loadServerSecret();
    if (!serverSecret) {
      return err(sharedCredentialError(server, "missing_shared"));
    }
    log.debug({ serverId, kind }, "using server-level upstream secret");
    return ok(serverSecret);
  }

  if (credentialMode === "subject_required") {
    const userSecret = await loadUserSecret();
    if (!userSecret) {
      return err(personalCredentialError(server, "missing_personal"));
    }
    if (Array.isArray(userSecret)) {
      return err(
        new BadRequestError(
          `This server has ${userSecret.length} connected accounts. Pass account as a label, email, or id. Connected: ${formatAccountList(userSecret)}.`,
        ),
      );
    }
    log.debug({ serverId, userId, kind, secretId: userSecret.id }, "using per-user upstream secret");
    return ok(userSecret);
  }

  const userSecret = await loadUserSecret();
  if (Array.isArray(userSecret)) {
    return err(
      new BadRequestError(
        `This server has ${userSecret.length} connected accounts. Pass account as a label, email, or id. Connected: ${formatAccountList(userSecret)}.`,
      ),
    );
  }
  if (userSecret) {
    log.debug({ serverId, userId, kind, secretId: userSecret.id }, "using per-user upstream secret");
    return ok(userSecret);
  }

  const serverSecret = await loadServerSecret();
  if (!serverSecret) {
    return err(personalCredentialError(server, "missing_personal"));
  }

  log.debug({ serverId, kind }, "using server-level upstream secret");
  return ok(serverSecret);
}

function decryptSecret(row: SecretRow): Result<string, JacklineError> {
  const boxResult = getSecretBox();
  if (boxResult.isErr()) return err(boxResult.error);

  const aad = secretAad({
    tenantId: row.tenantId,
    kind: row.kind,
    serverId: row.serverId,
    userId: row.userId,
    connectionId: row.connectionId,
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

/**
 * Lock the secret row (`SELECT … FOR UPDATE`) for the duration of a refresh so
 * the API (tool sync) and every gateway request serialize on one rotating
 * refresh token, and the rotated pair is written in the same transaction.
 */
export function lockSecretRow(row: SecretRow): OAuthSecretLock {
  return (fn) =>
    db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(secrets)
        .where(eq(secrets.id, row.id))
        .for("update")
        .limit(1);
      if (!locked) throw new Error("secret row no longer exists");

      const current = decryptSecret(locked);
      if (current.isErr()) throw current.error;

      return fn(current.value, async (plaintext) => {
        const boxResult = getSecretBox();
        if (boxResult.isErr()) throw boxResult.error;
        const encrypted = boxResult.value.encrypt(
          new TextEncoder().encode(plaintext),
          secretAad({
            tenantId: locked.tenantId,
            kind: locked.kind,
            serverId: locked.serverId,
            userId: locked.userId,
            connectionId: locked.connectionId,
          }),
        );
        if (encrypted.isErr()) throw encrypted.error;
        await tx
          .update(secrets)
          .set({
            ciphertext: encrypted.value.ciphertext,
            nonce: encrypted.value.nonce,
            keyVersion: encrypted.value.keyVersion,
            updatedAt: new Date(),
          })
          .where(eq(secrets.id, locked.id));
      });
    });
}

/** Refresh failed for a reason a reconnect will not fix (network, 5xx, config). */
export class UpstreamOAuthRefreshError extends JacklineError {
  readonly refreshFailure: "transient" | "config";

  constructor(
    server: Pick<UpstreamServerRow, "name">,
    failure: "transient" | "config",
    detail: string,
  ) {
    super(
      "INTERNAL",
      failure === "transient"
        ? `${server.name} OAuth token refresh failed temporarily (${detail}). Retry shortly; no reconnect needed.`
        : `${server.name} OAuth token refresh was rejected (${detail}). Check the server's OAuth client settings.`,
    );
    this.name = "UpstreamOAuthRefreshError";
    this.refreshFailure = failure;
  }
}

async function bearerFromPlaintext(
  log: Logger,
  server: UpstreamServerRow,
  secretRow: SecretRow,
  plaintext: string,
  options?: { forceRefresh?: boolean },
): Promise<Result<{ bearer: string; refreshed: boolean }, JacklineError>> {
  if (server.authMethod === "api_key") {
    return ok({ bearer: plaintext, refreshed: false });
  }

  if (server.authMethod === "oauth") {
    const token = await resolveStoredOAuthAccessToken({
      key: secretRow.id,
      plaintext,
      withLock: lockSecretRow(secretRow),
      ...(options?.forceRefresh ? { forceRefresh: true } : {}),
      // Shared OAuth app: refresh with the app's current (possibly rotated) secret.
      clientOverride: () =>
        loadOAuthClientOverrideForServer(log, secretRow.tenantId, server.id),
    });
    if (token.isErr()) {
      const failure = classifyOAuthRefreshFailure(token.error);
      const e = token.error as { status?: unknown; oauthError?: unknown };
      log.warn(
        {
          serverId: server.id,
          secretId: secretRow.id,
          personal: secretRow.userId != null,
          failure,
          status: e.status ?? null,
          oauthError: e.oauthError ?? null,
          detail: token.error.message,
        },
        "upstream OAuth token refresh failed",
      );
      if (failure !== "reauth") {
        return err(
          new UpstreamOAuthRefreshError(server, failure, token.error.message),
        );
      }
      const personal = secretRow.userId != null;
      return err(
        personal
          ? personalCredentialError(server, "expired_personal")
          : sharedCredentialError(server, "expired_shared"),
      );
    }
    // Compared in memory only: tells the retry logic (and logs) whether this
    // attempt carries a newly minted token without exposing either value.
    const stored = storedAccessToken(plaintext);
    return ok({
      bearer: token.value.accessToken,
      refreshed: stored == null || stored !== token.value.accessToken,
    });
  }

  return err(
    new NotImplementedError(
      `Upstream auth method "${server.authMethod}" is not supported yet`,
    ),
  );
}

function storedAccessToken(plaintext: string): string | null {
  const parsed = parseUpstreamOAuthSecret(plaintext);
  if (parsed.isErr()) return null;
  if (typeof parsed.value === "string") return parsed.value;
  return parsed.value.accessToken ?? null;
}

function storedTokenUrl(plaintext: string): string | null {
  const parsed = parseUpstreamOAuthSecret(plaintext);
  if (parsed.isErr() || typeof parsed.value === "string") return null;
  return parsed.value.tokenUrl ?? null;
}

export type ResolvedUpstreamAuth = {
  headers: Record<string, string>;
  /** Ids-only description of the credential used (safe to log). */
  auth: UpstreamAttemptAuth;
  /**
   * TEMPORARY (upstream-auth-diagnostics): log Google tokeninfo for this
   * bearer when JACKLINE_DEBUG_UPSTREAM_TOKENINFO=true. The token stays in
   * this closure; callers never see it. No-op when the flag is off.
   */
  inspectToken: (context: Record<string, string | number | boolean | null>) => Promise<void>;
};

const noInspect = async () => undefined;

/**
 * Resolve Authorization headers for an upstream server, plus which secret row
 * / account produced them and whether a refresh minted a new token.
 */
export async function resolveUpstreamAuth(
  log: Logger,
  tenantId: string,
  userId: string,
  server: UpstreamServerRow,
  options?: UpstreamAuthOptions,
): Promise<Result<ResolvedUpstreamAuth, JacklineError>> {
  if (server.status !== "active") {
    return err(new BadRequestError(`Server is ${server.status}`));
  }

  const secretRow = await loadUpstreamSecret(log, tenantId, server, userId, options);
  if (secretRow.isErr()) return err(secretRow.error);

  const plaintext = decryptSecret(secretRow.value);
  if (plaintext.isErr()) return err(plaintext.error);

  const bearer = await bearerFromPlaintext(
    log,
    server,
    secretRow.value,
    plaintext.value,
    options,
  );
  if (bearer.isErr()) return err(bearer.error);

  const auth: UpstreamAttemptAuth = {
    secretId: secretRow.value.id,
    upstreamAccountId: secretRow.value.upstreamAccountId ?? null,
    refreshed: bearer.value.refreshed,
  };
  if (options?.forceRefresh || bearer.value.refreshed) {
    log.info(
      {
        serverId: server.id,
        secretId: auth.secretId,
        upstreamAccountId: auth.upstreamAccountId,
        requestedAccountId: options?.accountId ?? null,
        forceRefresh: Boolean(options?.forceRefresh),
        refreshed: auth.refreshed,
      },
      "upstreamClient.resolveUpstreamAuth refreshed",
    );
  }

  const accessToken = bearer.value.bearer;
  const tokenUrl = server.authMethod === "oauth" ? storedTokenUrl(plaintext.value) : null;
  const inspectToken = tokenInfoDebugEnabled()
    ? (context: Record<string, string | number | boolean | null>) =>
        logGoogleTokenInfo({
          log,
          enabled: true,
          tokenUrl,
          accessToken,
          loadStoredEmail: () =>
            auth.upstreamAccountId
              ? loadUpstreamAccountEmail(tenantId, auth.upstreamAccountId)
              : Promise.resolve(null),
          context: {
            serverId: server.id,
            secretId: auth.secretId,
            upstreamAccountId: auth.upstreamAccountId,
            refreshed: auth.refreshed,
            ...context,
          },
        })
    : noInspect;

  return ok({
    headers: { Authorization: `Bearer ${accessToken}` },
    auth,
    inspectToken,
  });
}

/**
 * Resolve Authorization headers for an upstream server (MCP or HTTP API).
 */
export async function resolveUpstreamAuthHeaders(
  log: Logger,
  tenantId: string,
  userId: string,
  server: UpstreamServerRow,
  options?: UpstreamAuthOptions,
): Promise<Result<Record<string, string>, JacklineError>> {
  const resolved = await resolveUpstreamAuth(log, tenantId, userId, server, options);
  if (resolved.isErr()) return err(resolved.error);
  return ok(resolved.value.headers);
}

export function formatUpstreamError(
  cause: unknown,
  phase: "connect" | "list" | "call",
): JacklineError {
  const detail =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "unknown error";

  const prefix =
    phase === "connect"
      ? "Upstream MCP connection failed"
      : phase === "list"
        ? "Upstream tools/list failed"
        : "Upstream tool call failed";

  return new JacklineError("INTERNAL", `${prefix}: ${detail}`);
}

export type ConnectedUpstream = {
  client: McpHttpSession;
  close: () => Promise<void>;
  /** Credential this connection carries (ids only). */
  auth: UpstreamAttemptAuth | null;
  /** TEMPORARY tokeninfo diagnostic; no-op unless the debug flag is on. */
  inspectToken: ResolvedUpstreamAuth["inspectToken"];
};

/** Host only: base URLs can carry credentials in userinfo or query. */
export function upstreamHost(baseUrl: string): Record<string, string> {
  try {
    return { "server.address": new URL(baseUrl).hostname };
  } catch {
    return {};
  }
}

async function openUpstream(
  server: UpstreamServerRow,
  headers: Record<string, string>,
): Promise<Result<ConnectedUpstream, JacklineError>> {
  return withSpan(otelConfig, {
    name: "jackline.upstream.mcp.connect",
    tracerName: "jackline-gateway",
    kind: SpanKind.CLIENT,
    attributes: {
      "jackline.server.id": server.id,
      "jackline.upstream.kind": "mcp",
      ...upstreamHost(server.baseUrl),
    },
    fn: async () => {
      const opened = await openUpstreamUntraced(server, headers);
      if (opened.isErr()) markSpanError(opened.error);
      return opened;
    },
  });
}

async function openUpstreamUntraced(
  server: UpstreamServerRow,
  headers: Record<string, string>,
): Promise<Result<ConnectedUpstream, JacklineError>> {
  let baseUrl: URL;
  try {
    baseUrl = new URL(server.baseUrl);
  } catch {
    return err(new BadRequestError(`Invalid server baseUrl: ${server.baseUrl}`));
  }

  const fetchImpl = tracedFetch(otelConfig);
  try {
    const client = await connectMcpHttpClient({
      url: baseUrl,
      headers,
      fetch: fetchImpl,
      clientInfo: { name: "jackline-gateway", version: "0.0.0" },
      connectLegacy: async () => {
        const transport = new StreamableHTTPClientTransport(baseUrl, {
          requestInit: { headers },
          // Injects traceparent per request from the active span (connect, then
          // the enclosing jackline.upstream.mcp.call for tools/call).
          fetch: fetchImpl,
        });
        const sdkClient = new Client({ name: "jackline-gateway", version: "0.0.0" });
        try {
          await sdkClient.connect(transport as unknown as Transport);
        } catch (cause) {
          await sdkClient.close().catch(() => undefined);
          await transport.close().catch(() => undefined);
          throw cause;
        }
        return {
          era: "legacy" as const,
          protocolVersion: transport.protocolVersion ?? "2025-11-25",
          listTools: async (params) => listLegacyTools(sdkClient, params),
          callTool: async (call) =>
            callLegacyTool(sdkClient, call.name, call.arguments ?? {}),
          close: async () => {
            await sdkClient.close().catch(() => undefined);
            await transport.close().catch(() => undefined);
          },
        };
      },
    });
    return ok({
      client,
      close: client.close,
      auth: null,
      inspectToken: noInspect,
    });
  } catch (cause) {
    return err(formatUpstreamError(cause, "connect"));
  }
}

function withAuth(
  connected: Result<ConnectedUpstream, JacklineError>,
  resolved: ResolvedUpstreamAuth,
): Result<ConnectedUpstream, JacklineError> {
  return connected.map((c) => ({
    ...c,
    auth: resolved.auth,
    inspectToken: resolved.inspectToken,
  }));
}

/**
 * Open a short-lived MCP client to an upstream MCP server.
 * On invalid_token / unauthorized (and no forced refresh yet), force-refresh
 * OAuth once and retry.
 */
export async function connectUpstream(
  log: Logger,
  tenantId: string,
  userId: string,
  server: UpstreamServerRow,
  options?: UpstreamAuthOptions,
): Promise<Result<ConnectedUpstream, JacklineError>> {
  if (server.kind !== "mcp") {
    return err(
      new NotImplementedError(
        `Server kind "${server.kind}" is not an MCP upstream`,
      ),
    );
  }

  const resolved = await resolveUpstreamAuth(
    log,
    tenantId,
    userId,
    server,
    options,
  );
  if (resolved.isErr()) return err(resolved.error);

  const first = withAuth(await openUpstream(server, resolved.value.headers), resolved.value);
  if (first.isOk()) {
    await recordServerNegotiatedProtocol(
      log,
      tenantId,
      server.id,
      first.value.client.protocolVersion,
      first.value.client.era,
    );
    return first;
  }

  if (
    options?.forceRefresh ||
    server.authMethod !== "oauth" ||
    !isInvalidUpstreamTokenError(first.error.message)
  ) {
    return first;
  }

  log.info(
    {
      serverId: server.id,
      secretId: resolved.value.auth.secretId,
      upstreamAccountId: resolved.value.auth.upstreamAccountId,
      upstreamStatus: upstreamHttpStatusFromError(first.error),
      detail: sanitizeUpstreamErrorDetail(first.error.message),
    },
    "upstream MCP auth failed; force-refreshing OAuth and retrying connect",
  );
  await resolved.value.inspectToken({ phase: "connect", attempt: 1 });

  const refreshed = await resolveUpstreamAuth(
    log,
    tenantId,
    userId,
    server,
    { ...options, forceRefresh: true },
  );
  if (refreshed.isErr()) return err(refreshed.error);

  if (!refreshed.value.auth.refreshed) {
    // No new token could be minted: the grant is unusable → reconnect.
    return err(upstreamExpiredCredentialError(server));
  }

  const second = withAuth(await openUpstream(server, refreshed.value.headers), refreshed.value);
  if (second.isOk()) {
    await recordServerNegotiatedProtocol(
      log,
      tenantId,
      server.id,
      second.value.client.protocolVersion,
      second.value.client.era,
    );
  }
  if (second.isErr() && isInvalidUpstreamTokenError(second.error.message)) {
    log.warn(
      {
        serverId: server.id,
        secretIdBefore: resolved.value.auth.secretId,
        secretIdAfter: refreshed.value.auth.secretId,
        upstreamAccountId: refreshed.value.auth.upstreamAccountId,
        upstreamStatus: upstreamHttpStatusFromError(second.error),
        detail: sanitizeUpstreamErrorDetail(second.error.message),
      },
      "upstream MCP rejected a freshly refreshed token on connect",
    );
    await refreshed.value.inspectToken({ phase: "connect", attempt: 2 });
    return err(upstreamTokenRejectedError(server, second.error));
  }
  return second;
}

export async function loadUpstreamServer(
  tenantId: string,
  serverId: string,
): Promise<Result<UpstreamServerRow, JacklineError>> {
  const [row] = await db
    .select({
      id: servers.id,
      name: servers.name,
      baseUrl: servers.baseUrl,
      authMethod: servers.authMethod,
      credentialMode: servers.credentialMode,
      kind: servers.kind,
      status: servers.status,
      connectorKey: servers.connectorKey,
    })
    .from(servers)
    .where(and(eq(servers.id, serverId), eq(servers.tenantId, tenantId)))
    .limit(1);

  if (!row) {
    return err(new NotFoundError(`Server ${serverId} not found`));
  }

  return ok(row);
}
