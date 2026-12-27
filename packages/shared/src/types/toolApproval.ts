import z from "zod";

export const ToolApprovalStatusSchema = z.enum([
  "pending",
  "approved",
  "declined",
  "consumed",
  "expired",
]);

export const PublicToolApprovalSchema = z.strictObject({
  id: z.uuid(),
  status: ToolApprovalStatusSchema,
  serverId: z.uuid(),
  toolId: z.uuid(),
  toolName: z.string(),
  message: z.string(),
  requestedSchema: z.record(z.string(), z.unknown()),
  expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  tenantId: z.uuid(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const DecideToolApprovalBodySchema = z.strictObject({
  action: z.enum(["accept", "decline"]),
  content: z.record(z.string(), z.unknown()).optional(),
});

export type ToolApprovalStatus = z.infer<typeof ToolApprovalStatusSchema>;
export type PublicToolApproval = z.infer<typeof PublicToolApprovalSchema>;
export type DecideToolApprovalBody = z.infer<typeof DecideToolApprovalBodySchema>;
