import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  MeCurrentContextSchema,
  PublicMembershipSchema,
  PublicTenantSchema,
  PublicUserSchema,
} from "@jackline/shared";
import {
  ErrorEnvelopeSchema,
  successEnvelopeSchema,
} from "../../lib/http/envelope.js";

const MembershipContextSchema = PublicMembershipSchema.omit({
  userId: true,
  tenantId: true,
})
  .extend({
    tenant: PublicTenantSchema,
  })
  .openapi("MembershipContext");

const MeDataOpenApiSchema = z
  .strictObject({
    user: PublicUserSchema,
    memberships: z.array(MembershipContextSchema),
    mcpUrl: z
      .string()
      .optional()
      .openapi({ description: "Public MCP gateway URL for this deployment" }),
    current: MeCurrentContextSchema.optional().openapi({
      description:
        "Set for OAuth bearer requests: the tenant membership (role) the token acts with. Memberships are limited to that tenant.",
    }),
  })
  .openapi("MeData");

export const MeResponseSchema = successEnvelopeSchema(
  MeDataOpenApiSchema,
  "MeResponse",
);

const get = defineRoute({
  method: "get",
  path: "/me",
  selfService: "Caller's own user and membership contexts; no tenant selected",
  tags: ["Auth"],
  summary: "Current user and membership contexts",
  description:
    "Works with a browser session cookie (all memberships) or an OAuth bearer token such as a `jackline login` user token (only the token's tenant, plus `current`).",
  security: [{ bearerAuth: [] }, { sessionCookie: [] }],
  responses: {
    200: {
      description: "Authenticated session context",
      content: {
        "application/json": {
          schema: MeResponseSchema,
        },
      },
    },
    401: {
      description: "Not authenticated",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
    500: {
      description: "Internal error",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
  },
});

export const meRoutes = { get } as const;
