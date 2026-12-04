import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  ClientKindSchema,
  ClientRegistrationTypeSchema,
  cursorPageSchema,
  MembershipRoleInputSchema,
  MintedClientCredentialsSchema,
  PublicClientSchema,
} from "@jackline/shared";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";
import {
  notFoundError,
  tenantScopedErrors,
} from "../../lib/http/errorResponses.js";
import { PaginationQuerySchema } from "../../lib/http/pagination.js";
import { TenantIdHeaderSchema } from "../../lib/request/tenantHeader.js";

const ClientIdParamSchema = z
  .object({
    id: z.uuid().openapi({
      param: { name: "id", in: "path" },
      example: "00000000-0000-4000-8000-000000000000",
    }),
  })
  .openapi("ClientIdParam");

const ListClientsQuerySchema = PaginationQuerySchema.extend({
  kind: ClientKindSchema.optional().openapi({
    param: { name: "kind", in: "query" },
    description: "Filter by client kind",
  }),
}).openapi("ListClientsQuery");

const CreateClientBodySchema = z
  .strictObject({
    name: z.string().min(1),
    kind: ClientKindSchema,
    /** Required. Must be a role the caller can assign. */
    apiRole: MembershipRoleInputSchema,
    apiTeam: z.string().trim().min(1).max(100).nullable().optional(),
    ownerUserId: z.string().min(1).nullable().optional(),
    registrationType: ClientRegistrationTypeSchema.optional(),
  })
  .openapi("CreateClientBody");

const UpdateClientBodySchema = z
  .strictObject({
    name: z.string().min(1).optional(),
    kind: ClientKindSchema.optional(),
    apiRole: MembershipRoleInputSchema.optional(),
    apiTeam: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field is required",
  })
  .openapi("UpdateClientBody");

const ClientResponseSchema = successEnvelopeSchema(
  PublicClientSchema,
  "ClientResponse",
);

const ClientListResponseSchema = successEnvelopeSchema(
  cursorPageSchema(PublicClientSchema),
  "ClientListResponse",
);

const MintedCredentialsResponseSchema = successEnvelopeSchema(
  MintedClientCredentialsSchema,
  "MintedClientCredentialsResponse",
);

const RotateCredentialsBodySchema = z
  .strictObject({
    apiRole: MembershipRoleInputSchema.optional(),
    apiTeam: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .openapi("RotateClientCredentialsBody");

const clientNotFound = notFoundError("Client not found");

const list = defineRoute({
  method: "get",
  path: "/clients",
  permission: "clients:read",
  tags: ["Clients"],
  summary: "List clients for the active tenant",
  request: {
    headers: TenantIdHeaderSchema,
    query: ListClientsQuerySchema,
  },
  responses: {
    200: {
      description: "Cursor page of clients (newest first)",
      content: {
        "application/json": { schema: ClientListResponseSchema },
      },
    },
    ...tenantScopedErrors,
  },
});

const create = defineRoute({
  method: "post",
  path: "/clients",
  permission: "clients:create",
  tags: ["Clients"],
  summary: "Create a client (members: own interactive; admins: any)",
  description: "apiRole is required and must be a role the caller can grant (`canAssignRole`). There is no default.",
  request: {
    headers: TenantIdHeaderSchema,
    body: {
      content: { "application/json": { schema: CreateClientBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      description: "Client created",
      content: {
        "application/json": { schema: ClientResponseSchema },
      },
    },
    ...tenantScopedErrors,
  },
});

const get = defineRoute({
  method: "get",
  path: "/clients/{id}",
  permission: "clients:read",
  tags: ["Clients"],
  summary: "Get a client by id",
  request: {
    headers: TenantIdHeaderSchema,
    params: ClientIdParamSchema,
  },
  responses: {
    200: {
      description: "Client",
      content: {
        "application/json": { schema: ClientResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...clientNotFound,
  },
});

const update = defineRoute({
  method: "patch",
  path: "/clients/{id}",
  permission: "clients:update",
  tags: ["Clients"],
  summary: "Update a client you manage",
  request: {
    headers: TenantIdHeaderSchema,
    params: ClientIdParamSchema,
    body: {
      content: { "application/json": { schema: UpdateClientBodySchema } },
      required: true,
    },
  },
  responses: {
    200: {
      description: "Client updated",
      content: {
        "application/json": { schema: ClientResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...clientNotFound,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/clients/{id}",
  permission: "clients:delete",
  tags: ["Clients"],
  summary: "Delete a client you manage",
  request: {
    headers: TenantIdHeaderSchema,
    params: ClientIdParamSchema,
  },
  responses: {
    200: {
      description: "Client deleted",
      content: {
        "application/json": { schema: ClientResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...clientNotFound,
  },
});

const rotateCredentials = defineRoute({
  method: "post",
  path: "/clients/{id}/credentials",
  permission: "clients:manage_credentials",
  tags: ["Clients"],
  summary: "Mint or rotate OAuth2 client credentials",
  description:
    "Only service clients can hold client_credentials. The client_secret is shown once. Existing access tokens for this client are revoked.",
  request: {
    headers: TenantIdHeaderSchema,
    params: ClientIdParamSchema,
    body: {
      content: { "application/json": { schema: RotateCredentialsBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      description: "Credentials minted; store client_secret now — it is not shown again",
      content: {
        "application/json": { schema: MintedCredentialsResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...clientNotFound,
  },
});

const revokeCredentials = defineRoute({
  method: "delete",
  path: "/clients/{id}/credentials",
  permission: "clients:manage_credentials",
  tags: ["Clients"],
  summary: "Revoke OAuth2 client credentials",
  description:
    "Clears the client_secret and revokes outstanding access tokens for this client.",
  request: {
    headers: TenantIdHeaderSchema,
    params: ClientIdParamSchema,
  },
  responses: {
    200: {
      description: "Credentials revoked",
      content: {
        "application/json": { schema: ClientResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...clientNotFound,
  },
});

export const clientRoutes = {
  list,
  create,
  get,
  update,
  delete: remove,
  rotateCredentials,
  revokeCredentials,
} as const;
