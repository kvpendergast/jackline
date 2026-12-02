import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  cursorPageSchema,
  PublicServerSchema,
  ServerAuthMethodSchema,
  ServerCredentialModeSchema,
  ServerKindSchema,
  ServerSourceSchema,
  ServerStatusSchema,
  SyncToolsResultSchema,
} from "@jackline/shared";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";
import {
  notFoundError,
  tenantScopedErrors,
} from "../../lib/http/errorResponses.js";
import { PaginationQuerySchema } from "../../lib/http/pagination.js";
import { requireFullAdmin } from "../../lib/request/requireFullAdmin.js";
import { TenantIdHeaderSchema } from "../../lib/request/tenantHeader.js";

const ServerIdParamSchema = z
  .object({
    id: z.uuid().openapi({
      param: { name: "id", in: "path" },
      example: "00000000-0000-4000-8000-000000000000",
    }),
  })
  .openapi("ServerIdParam");

const CreateServerBodySchema = z
  .strictObject({
    name: z.string().min(1),
    baseUrl: z.url(),
    authMethod: ServerAuthMethodSchema,
    kind: ServerKindSchema,
    source: ServerSourceSchema.optional(),
    credentialMode: ServerCredentialModeSchema.optional(),
    connectorKey: z.string().min(1).nullable().optional(),
    docsUrl: z.url().nullable().optional(),
    oauthAuthorizeUrl: z.url().nullable().optional(),
    oauthTokenUrl: z.url().nullable().optional(),
    oauthScopes: z.string().min(1).nullable().optional(),
    oauthRegistrationUrl: z.url().nullable().optional(),
    oauthResource: z.url().nullable().optional(),
    oauthClientId: z.string().min(1).nullable().optional(),
    /** Link a shared OAuth app (its client id + secret win over oauthClientId). */
    oauthAppId: z.uuid().nullable().optional(),
  })
  .openapi("CreateServerBody");

const UpdateServerBodySchema = z
  .strictObject({
    name: z.string().min(1).optional(),
    baseUrl: z.url().optional(),
    authMethod: ServerAuthMethodSchema.optional(),
    kind: ServerKindSchema.optional(),
    source: ServerSourceSchema.optional(),
    status: ServerStatusSchema.optional(),
    credentialMode: ServerCredentialModeSchema.optional(),
    connectorKey: z.string().min(1).nullable().optional(),
    docsUrl: z.url().nullable().optional(),
    oauthAuthorizeUrl: z.url().nullable().optional(),
    oauthTokenUrl: z.url().nullable().optional(),
    oauthScopes: z.string().min(1).nullable().optional(),
    oauthRegistrationUrl: z.url().nullable().optional(),
    oauthResource: z.url().nullable().optional(),
    oauthClientId: z.string().min(1).nullable().optional(),
    /** Link a shared OAuth app (its client id + secret win over oauthClientId). */
    oauthAppId: z.uuid().nullable().optional(),
    requiresApproval: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field is required",
  })
  .openapi("UpdateServerBody");

const ServerResponseSchema = successEnvelopeSchema(
  PublicServerSchema,
  "ServerResponse",
);

const ServerListResponseSchema = successEnvelopeSchema(
  cursorPageSchema(PublicServerSchema),
  "ServerListResponse",
);

const serverNotFound = notFoundError("Server not found");

const list = defineRoute({
  method: "get",
  path: "/servers",
  permission: "servers:read",
  tags: ["Servers"],
  summary: "List servers for the active tenant",
  request: {
    headers: TenantIdHeaderSchema,
    query: PaginationQuerySchema,
  },
  responses: {
    200: {
      description: "Cursor page of servers (newest first)",
      content: {
        "application/json": { schema: ServerListResponseSchema },
      },
    },
    ...tenantScopedErrors,
  },
});

const create = defineRoute({
  method: "post",
  path: "/servers",
  permission: "servers:create",
  tags: ["Servers"],
  summary: "Create a server",
  middleware: [requireFullAdmin] as const,
  request: {
    headers: TenantIdHeaderSchema,
    body: {
      content: { "application/json": { schema: CreateServerBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      description: "Server created",
      content: {
        "application/json": { schema: ServerResponseSchema },
      },
    },
    ...tenantScopedErrors,
  },
});

const get = defineRoute({
  method: "get",
  path: "/servers/{id}",
  permission: "servers:read",
  tags: ["Servers"],
  summary: "Get a server by id",
  request: {
    headers: TenantIdHeaderSchema,
    params: ServerIdParamSchema,
  },
  responses: {
    200: {
      description: "Server",
      content: {
        "application/json": { schema: ServerResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...serverNotFound,
  },
});

const update = defineRoute({
  method: "patch",
  path: "/servers/{id}",
  permission: "servers:update",
  tags: ["Servers"],
  summary: "Update a server",
  middleware: [requireFullAdmin] as const,
  request: {
    headers: TenantIdHeaderSchema,
    params: ServerIdParamSchema,
    body: {
      content: { "application/json": { schema: UpdateServerBodySchema } },
      required: true,
    },
  },
  responses: {
    200: {
      description: "Server updated",
      content: {
        "application/json": { schema: ServerResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...serverNotFound,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/servers/{id}",
  permission: "servers:delete",
  tags: ["Servers"],
  summary: "Delete a server",
  middleware: [requireFullAdmin] as const,
  request: {
    headers: TenantIdHeaderSchema,
    params: ServerIdParamSchema,
  },
  responses: {
    200: {
      description: "Server deleted",
      content: {
        "application/json": { schema: ServerResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...serverNotFound,
  },
});

const SyncToolsResponseSchema = successEnvelopeSchema(
  SyncToolsResultSchema,
  "SyncToolsResponse",
);

const syncTools = defineRoute({
  method: "post",
  path: "/servers/{id}/sync-tools",
  permission: "servers:sync",
  tags: ["Servers"],
  summary: "Discover tools from upstream MCP tools/list or OpenAPI docsUrl",
  middleware: [requireFullAdmin] as const,
  request: {
    headers: TenantIdHeaderSchema,
    params: ServerIdParamSchema,
  },
  responses: {
    200: {
      description: "Sync result",
      content: {
        "application/json": { schema: SyncToolsResponseSchema },
      },
    },
    ...tenantScopedErrors,
    ...serverNotFound,
  },
});

const DiscoverOauthBodySchema = z
  .strictObject({ baseUrl: z.url() })
  .openapi("DiscoverOauthBody");

const DiscoverOauthResultSchema = z
  .object({
    resource: z.string().nullable(),
    authorizeUrl: z.string(),
    tokenUrl: z.string(),
    registrationUrl: z.string().nullable(),
    scopes: z.string().nullable(),
    issuer: z.string().nullable(),
  })
  .openapi("DiscoverOauthResult");

const discoverOauth = defineRoute({
  method: "post",
  path: "/servers/discover-oauth",
  permission: "servers:create",
  tags: ["Servers"],
  summary:
    "Discover OAuth endpoints (RFC 9728 / 8414) and dynamic registration for a remote MCP URL",
  middleware: [requireFullAdmin] as const,
  request: {
    headers: TenantIdHeaderSchema,
    body: {
      content: { "application/json": { schema: DiscoverOauthBodySchema } },
      required: true,
    },
  },
  responses: {
    200: {
      description: "Discovered OAuth metadata",
      content: {
        "application/json": {
          schema: successEnvelopeSchema(
            DiscoverOauthResultSchema,
            "DiscoverOauthResponse",
          ),
        },
      },
    },
    ...tenantScopedErrors,
  },
});

export const serverRoutes = {
  discoverOauth,
  list,
  create,
  get,
  update,
  syncTools,
  delete: remove,
} as const;
