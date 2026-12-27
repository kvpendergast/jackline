import { randomBytes } from "node:crypto";
import { err, ok, type Result } from "neverthrow";
import type { SecretBox } from "@jackline/crypto";
import { BadRequestError, type JacklineError } from "@jackline/shared";

export const REQUEST_STATE_TTL_MS = 15 * 60 * 1000;
export const REQUEST_STATE_KIND = "mcp_request_state";

export type SealedRequestStatePayload = {
  v: 1;
  nonce: string;
  tenantId: string;
  userId: string;
  connectionId: string;
  serverId: string;
  toolId: string;
  toolName: string;
  argsDigest: string;
  accountId: string | null;
  upstreamRequestState: string | null;
  exp: number;
};

/** AAD binds the blob to the authenticated principal and connection. */
export function requestStateAad(input: {
  tenantId: string;
  userId: string;
  connectionId: string;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      input.tenantId,
      REQUEST_STATE_KIND,
      input.userId,
      input.connectionId,
    ].join("|"),
  );
}

export function sealRequestState(
  box: SecretBox,
  payload: Omit<SealedRequestStatePayload, "v" | "nonce"> & { nonce?: string },
): Result<string, JacklineError> {
  const full: SealedRequestStatePayload = {
    v: 1,
    nonce: payload.nonce ?? randomBytes(16).toString("hex"),
    tenantId: payload.tenantId,
    userId: payload.userId,
    connectionId: payload.connectionId,
    serverId: payload.serverId,
    toolId: payload.toolId,
    toolName: payload.toolName,
    argsDigest: payload.argsDigest,
    accountId: payload.accountId,
    upstreamRequestState: payload.upstreamRequestState,
    exp: payload.exp,
  };
  const encrypted = box.encrypt(
    new TextEncoder().encode(JSON.stringify(full)),
    requestStateAad(full),
  );
  if (encrypted.isErr()) return err(encrypted.error);
  const packed = Buffer.concat([
    encrypted.value.nonce,
    encrypted.value.ciphertext,
  ]);
  return ok(
    `jklrs1.${encrypted.value.keyVersion}.${packed.toString("base64url")}`,
  );
}

export function unsealRequestState(
  box: SecretBox,
  token: string,
  expected: {
    tenantId: string;
    userId: string;
    connectionId: string;
  },
  now = Date.now(),
): Result<SealedRequestStatePayload, JacklineError> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "jklrs1") {
    return err(new BadRequestError("Invalid requestState"));
  }
  const keyVersion = Number(parts[1]);
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    return err(new BadRequestError("Invalid requestState"));
  }
  let packed: Buffer;
  try {
    packed = Buffer.from(parts[2] ?? "", "base64url");
  } catch {
    return err(new BadRequestError("Invalid requestState"));
  }
  if (packed.length < 13) {
    return err(new BadRequestError("Invalid requestState"));
  }
  const nonce = packed.subarray(0, 12);
  const ciphertext = packed.subarray(12);
  const decrypted = box.decrypt(
    { ciphertext, nonce, keyVersion },
    requestStateAad(expected),
  );
  if (decrypted.isErr()) {
    return err(new BadRequestError("Invalid requestState"));
  }
  return parsePayload(decrypted.value, expected, now);
}

function parsePayload(
  bytes: Uint8Array,
  expected: { tenantId: string; userId: string; connectionId: string },
  now: number,
): Result<SealedRequestStatePayload, JacklineError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return err(new BadRequestError("Invalid requestState"));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return err(new BadRequestError("Invalid requestState"));
  }
  const row = parsed as Record<string, unknown>;
  if (row["v"] !== 1) return err(new BadRequestError("Invalid requestState"));
  const payload: SealedRequestStatePayload = {
    v: 1,
    nonce: String(row["nonce"] ?? ""),
    tenantId: String(row["tenantId"] ?? ""),
    userId: String(row["userId"] ?? ""),
    connectionId: String(row["connectionId"] ?? ""),
    serverId: String(row["serverId"] ?? ""),
    toolId: String(row["toolId"] ?? ""),
    toolName: String(row["toolName"] ?? ""),
    argsDigest: String(row["argsDigest"] ?? ""),
    accountId: typeof row["accountId"] === "string" ? row["accountId"] : null,
    upstreamRequestState:
      typeof row["upstreamRequestState"] === "string"
        ? row["upstreamRequestState"]
        : null,
    exp: typeof row["exp"] === "number" ? row["exp"] : 0,
  };
  if (
    payload.tenantId !== expected.tenantId ||
    payload.userId !== expected.userId ||
    payload.connectionId !== expected.connectionId
  ) {
    return err(new BadRequestError("Invalid requestState"));
  }
  if (payload.exp <= now) {
    return err(new BadRequestError("requestState expired"));
  }
  if (!payload.nonce || !payload.toolId || !payload.argsDigest) {
    return err(new BadRequestError("Invalid requestState"));
  }
  return ok(payload);
}
