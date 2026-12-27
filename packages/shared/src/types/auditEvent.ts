import z from "zod";

export const AuditOutcomeSchema = z.enum([
  "allow",
  "deny",
  "allow_upstream_error",
]);

export const PublicAuditEventSchema = z.strictObject({
  id: z.uuid(),
  tenantId: z.uuid(),
  connectionId: z.uuid().nullable(),
  clientId: z.uuid().nullable(),
  userId: z.string().nullable(),
  toolId: z.uuid().nullable(),
  toolName: z.string(),
  serverId: z.uuid().nullable(),
  outcome: AuditOutcomeSchema,
  reason: z.string().nullable(),
  requestId: z.string(),
  latencyMs: z.number().int(),
  requestArgs: z.unknown().nullable(),
  responseBody: z.unknown().nullable(),
  createdAt: z.iso.datetime(),
  clientProtocolVersion: z.string().nullable(),
  clientProtocolEra: z.enum(["modern", "legacy"]).nullable(),
  upstreamProtocolVersion: z.string().nullable(),
  upstreamProtocolEra: z.enum(["modern", "legacy"]).nullable(),
});

export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;
export type PublicAuditEvent = z.infer<typeof PublicAuditEventSchema>;
