import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  ErrorEnvelopeSchema,
  successEnvelopeSchema,
} from "../../lib/http/envelope.js";
import { PublicMembershipSchema, PublicTenantSchema, PublicUserSchema } from "@jackline/shared";

const SignupBodySchema = z
  .strictObject({
    email: z.email(),
    password: z.string().min(8),
    name: z.string().min(1),
    organizationName: z.string().min(1),
  })
  .openapi("SignupBody");

const SignupDataSchema = z
  .strictObject({
    user: PublicUserSchema,
    tenant: PublicTenantSchema,
    membership: PublicMembershipSchema,
  })
  .openapi("SignupData");

const SignupResponseSchema = successEnvelopeSchema(
  SignupDataSchema,
  "SignupResponse",
);

const SignupStatusSchema = z
  .strictObject({
    open: z.boolean(),
  })
  .openapi("SignupStatus");

const SignupStatusResponseSchema = successEnvelopeSchema(
  SignupStatusSchema,
  "SignupStatusResponse",
);

const status = defineRoute({
  method: "get",
  path: "/signup/status",
  public: "Signup screen checks whether organization signup is open",
  tags: ["Auth"],
  summary: "Whether organization signup is open",
  description:
    "Returns whether `/api/v1/signup` can create a new organization (tenancy limits). Separate from Better Auth public email signup, which is disabled once any tenant exists.",
  responses: {
    200: {
      description: "Signup availability",
      content: {
        "application/json": {
          schema: SignupStatusResponseSchema,
        },
      },
    },
    500: {
      description: "Internal error",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
  },
});

const create = defineRoute({
  method: "post",
  path: "/signup",
  public: "Creates an organization and its first user (rate limited)",
  tags: ["Auth"],
  summary: "Create organization and first admin user",
  request: {
    body: {
      content: { "application/json": { schema: SignupBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      description: "Organization created",
      content: {
        "application/json": {
          schema: SignupResponseSchema,
        },
      },
    },
    400: {
      description: "Validation or signup error",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
    409: {
      description: "Tenant limit reached",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
    500: {
      description: "Internal error",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
  },
});

const SocialSignupBodySchema = z
  .strictObject({
    organizationName: z.string().min(1),
  })
  .openapi("SocialSignupBody");

const createSocial = defineRoute({
  method: "post",
  path: "/signup/social",
  selfService: "Signed-in social-login user creates their own organization",
  tags: ["Auth"],
  summary: "Create organization for an authenticated social-login user",
  request: {
    body: {
      content: { "application/json": { schema: SocialSignupBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      description: "Organization created",
      content: {
        "application/json": {
          schema: SignupResponseSchema,
        },
      },
    },
    400: {
      description: "Validation or signup error",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
    409: {
      description: "Tenant limit reached",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
    500: {
      description: "Internal error",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
  },
});

export const signupRoutes = { status, create, createSocial } as const;
