import { z } from "@hono/zod-openapi";
import { MembershipRoleInputSchema, MembershipRoleSchema } from "@jackline/shared";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";
import {
  notFoundError,
  tenantScopedErrors,
} from "../../lib/http/errorResponses.js";
import { TenantIdHeaderSchema } from "../../lib/request/tenantHeader.js";

const MembershipIdParamSchema = z
  .object({
    membershipId: z.uuid().openapi({
      param: { name: "membershipId", in: "path" },
    }),
  })
  .openapi("MembershipIdParam");

export const PublicMemberSchema = z
  .strictObject({
    membershipId: z.uuid(),
    userId: z.string(),
    role: MembershipRoleSchema,
    team: z.string().nullable(),
  })
  .openapi("PublicMember");

const UpdateMemberRoleBodySchema = z
  .strictObject({
    role: MembershipRoleInputSchema,
    /** Team for `team_admin` / `member`. Omit to keep the current team. */
    team: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .openapi("UpdateMemberRoleBody");

const RemovedMemberSchema = z
  .strictObject({
    membershipId: z.uuid(),
    userId: z.string(),
    connectionsDisabled: z.number().int(),
    gatewayTokensRevoked: z.number().int(),
    oauthTokensRevoked: z.number().int(),
    sessionsEnded: z.boolean(),
  })
  .openapi("RemovedMember");

const MemberResponseSchema = successEnvelopeSchema(
  PublicMemberSchema,
  "MemberResponse",
);
const RemovedMemberResponseSchema = successEnvelopeSchema(
  RemovedMemberSchema,
  "RemovedMemberResponse",
);

const updateRole = defineRoute({
  method: "patch",
  path: "/settings/members/{membershipId}",
  permission: "members:update_role",
  tags: ["Settings"],
  summary: "Change a member's role",
  description:
    "Nobody can grant a role above their own, change their own role, or demote the last owner. Team admins act only on members of their team.",
  request: {
    headers: TenantIdHeaderSchema,
    params: MembershipIdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: UpdateMemberRoleBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Updated membership",
      content: { "application/json": { schema: MemberResponseSchema } },
    },
    ...notFoundError("Membership not found"),
    ...tenantScopedErrors,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/settings/members/{membershipId}",
  permission: "members:remove",
  tags: ["Settings"],
  summary: "Remove a member from the organization",
  description:
    "Disables the member's connections, revokes their gateway and OAuth tokens, and ends their sessions when they belong to no other organization. Cannot remove yourself or the last owner.",
  request: {
    headers: TenantIdHeaderSchema,
    params: MembershipIdParamSchema,
  },
  responses: {
    200: {
      description: "Removed membership and what was revoked",
      content: { "application/json": { schema: RemovedMemberResponseSchema } },
    },
    ...notFoundError("Membership not found"),
    ...tenantScopedErrors,
  },
});

export const memberRoutes = { updateRole, remove } as const;
