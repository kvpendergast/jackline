import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  DecideToolApprovalBodySchema,
  PublicToolApprovalSchema,
} from "@jackline/shared";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";
import {
  notFoundError,
  tenantScopedErrors,
} from "../../lib/http/errorResponses.js";
import { TenantIdHeaderSchema } from "../../lib/request/tenantHeader.js";

const ToolApprovalIdParamSchema = z
  .object({
    id: z.uuid().openapi({
      param: { name: "id", in: "path" },
      example: "00000000-0000-4000-8000-000000000000",
    }),
  })
  .openapi("ToolApprovalIdParam");

const ToolApprovalResponseSchema = successEnvelopeSchema(
  PublicToolApprovalSchema,
  "ToolApprovalResponse",
);

const ToolApprovalListResponseSchema = successEnvelopeSchema(
  z.strictObject({ items: z.array(PublicToolApprovalSchema) }),
  "ToolApprovalListResponse",
);

const list = defineRoute({
  method: "get",
  path: "/tool-approvals",
  selfService: "Caller's own upstream tool approvals (filtered by user id)",
  tags: ["ToolApprovals"],
  summary: "List pending upstream tool approvals for the current user",
  request: {
    headers: TenantIdHeaderSchema,
  },
  responses: {
    200: {
      description: "Tool approvals",
      content: {
        "application/json": { schema: ToolApprovalListResponseSchema },
      },
    },
    ...tenantScopedErrors,
  },
});

const get = defineRoute({
  method: "get",
  path: "/tool-approvals/{id}",
  selfService: "Caller's own upstream tool approvals (filtered by user id)",
  tags: ["ToolApprovals"],
  summary: "Get one of the current user's tool approvals",
  request: {
    headers: TenantIdHeaderSchema,
    params: ToolApprovalIdParamSchema,
  },
  responses: {
    200: {
      description: "Tool approval",
      content: {
        "application/json": { schema: ToolApprovalResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...notFoundError("Tool approval not found"),
  },
});

const decide = defineRoute({
  method: "post",
  path: "/tool-approvals/{id}/decide",
  selfService: "Caller's own upstream tool approvals (filtered by user id)",
  tags: ["ToolApprovals"],
  summary: "Allow or decline a pending upstream tool approval",
  request: {
    headers: TenantIdHeaderSchema,
    params: ToolApprovalIdParamSchema,
    body: {
      content: {
        "application/json": { schema: DecideToolApprovalBodySchema },
      },
      required: true,
    },
  },
  responses: {
    200: {
      description: "Decision recorded",
      content: {
        "application/json": { schema: ToolApprovalResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...notFoundError("Tool approval not found"),
  },
});

export const toolApprovalRoutes = {
  list,
  get,
  decide,
} as const;
