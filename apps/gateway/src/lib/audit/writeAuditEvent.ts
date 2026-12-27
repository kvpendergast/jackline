import type { Logger } from "pino";
import { db, auditEvents, type AuditOutcome } from "@jackline/db";
import { getConfig } from "@jackline/shared";
import {
  buildAuditPayloadColumns,
  type AuditPayloadInput,
} from "./auditPayload.js";

export type WriteAuditEventInput = AuditPayloadInput & {
  tenantId: string;
  connectionId: string;
  clientId: string;
  userId: string;
  toolId: string | null;
  toolName: string;
  serverId: string | null;
  outcome: AuditOutcome;
  reason: string | null;
  requestId: string;
  latencyMs: number;
  clientProtocolVersion?: string | null;
  clientProtocolEra?: string | null;
  upstreamProtocolVersion?: string | null;
  upstreamProtocolEra?: string | null;
};

function capturePayloadsEnabled(): boolean {
  return getConfig()
    .map((config) => config.JACKLINE_AUDIT_CAPTURE_PAYLOADS)
    .unwrapOr(false);
}

/** Best-effort insert — never throws to the tool-call path. */
export async function writeAuditEvent(
  log: Logger,
  input: WriteAuditEventInput,
): Promise<void> {
  const { toolArgs: _args, toolResult: _result, details: _details, ...meta } =
    input;
  const payload = buildAuditPayloadColumns(input, capturePayloadsEnabled());
  try {
    await db.insert(auditEvents).values({
      tenantId: meta.tenantId,
      connectionId: meta.connectionId,
      clientId: meta.clientId,
      userId: meta.userId,
      toolId: meta.toolId,
      toolName: meta.toolName,
      serverId: meta.serverId,
      outcome: meta.outcome,
      reason: meta.reason,
      requestId: meta.requestId,
      latencyMs: meta.latencyMs,
      requestArgs: payload.requestArgs,
      responseBody: payload.responseBody,
      clientProtocolVersion: meta.clientProtocolVersion ?? null,
      clientProtocolEra: meta.clientProtocolEra ?? null,
      upstreamProtocolVersion: meta.upstreamProtocolVersion ?? null,
      upstreamProtocolEra: meta.upstreamProtocolEra ?? null,
    });
  } catch (cause) {
    // Tool arguments and upstream responses can hold user data or tokens, so
    // they are left out of the log line (the audit row is what failed).
    log.error({ err: cause, ...meta }, "writeAuditEvent failed");
  }
}
