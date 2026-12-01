import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  AuthCompleteBodySchema,
  AuthCompleteResultSchema,
} from "@jackline/shared";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";

const AuthCompleteResponseSchema = successEnvelopeSchema(
  AuthCompleteResultSchema,
  "AuthCompleteResponse",
);

const complete = defineRoute({
  method: "post",
  path: "/auth/complete",
  selfService: "Post-login routing for the signed-in session; runs before a tenant is selected",
  tags: ["Auth"],
  summary: "Resolve post-login/signup routing (SSO enforcement, domain join)",
  request: {
    body: {
      content: { "application/json": { schema: AuthCompleteBodySchema } },
      required: true,
    },
  },
  responses: {
    200: {
      description: "Next auth step for the client",
      content: {
        "application/json": { schema: AuthCompleteResponseSchema },
      },
    },
  },
});

export const authCompleteRoutes = { complete } as const;
