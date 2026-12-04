import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import {
  AgentDirectoryResponseSchema,
  ApproveKnockBodySchema,
  CreateAgentBodySchema,
  DenyKnockBodySchema,
  ExchangeTrustGrantBodySchema,
  MintedPeerGrantCredentialSchema,
  PublicAgentSchema,
  PublicKnockSchema,
  PublicTrustGrantSchema,
  AgentTranscriptResponseSchema,
  UpdateAgentBodySchema,
} from "@jackline/shared";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";
import {
  notFoundError,
  tenantScopedErrors,
} from "../../lib/http/errorResponses.js";
import { TenantIdHeaderSchema } from "../../lib/request/tenantHeader.js";

const AgentIdParamSchema = z
  .object({
    id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
  })
  .openapi("AgentIdParam");

const KnockIdParamSchema = z
  .object({
    id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
  })
  .openapi("KnockIdParam");

const GrantIdParamSchema = z
  .object({
    id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
  })
  .openapi("GrantIdParam");

const SetAgentToolsBodyOpenApiSchema = z
  .strictObject({
    toolIds: z.array(z.uuid()),
  })
  .openapi("SetAgentToolsBody");

const AgentListResponseSchema = successEnvelopeSchema(
  z.strictObject({ items: z.array(PublicAgentSchema) }),
  "AgentListResponse",
);

const AgentResponseSchema = successEnvelopeSchema(
  PublicAgentSchema,
  "AgentResponse",
);

const KnockListResponseSchema = successEnvelopeSchema(
  z.strictObject({ items: z.array(PublicKnockSchema) }),
  "KnockListResponse",
);

const TrustGrantListResponseSchema = successEnvelopeSchema(
  z.strictObject({ items: z.array(PublicTrustGrantSchema) }),
  "TrustGrantListResponse",
);

const DirectoryResponseSchema = successEnvelopeSchema(
  AgentDirectoryResponseSchema,
  "AgentDirectoryResponse",
);

const ExchangeResponseSchema = successEnvelopeSchema(
  MintedPeerGrantCredentialSchema,
  "ExchangeTrustGrantResponse",
);

const TranscriptResponseSchema = successEnvelopeSchema(
  AgentTranscriptResponseSchema,
  "AgentTranscriptResponse",
);

export const agentRoutes = {
  list: defineRoute({
    method: "get",
    path: "/agents",
    permission: "agents:read",
    tags: ["Agents"],
    summary: "List my agents (or, with scope=managed, agents I can oversee)",
    request: {
      headers: TenantIdHeaderSchema,
      query: z.object({
        scope: z.enum(["own", "managed"]).optional().openapi({
          param: { name: "scope", in: "query" },
          description:
            "managed: agents of members in your scope (owners/admins: tenant, team admins: team) for the kill switch",
        }),
      }),
    },
    responses: {
      200: {
        content: { "application/json": { schema: AgentListResponseSchema } },
        description: "Agent list",
      },
      ...tenantScopedErrors,
    },
  }),

  create: defineRoute({
    method: "post",
    path: "/agents",
    permission: "agents:create",
    tags: ["Agents"],
    summary: "Create an agent",
    request: {
      headers: TenantIdHeaderSchema,
      body: {
        content: { "application/json": { schema: CreateAgentBodySchema } },
      },
    },
    responses: {
      201: {
        content: { "application/json": { schema: AgentResponseSchema } },
        description: "Created agent",
      },
      ...tenantScopedErrors,
    },
  }),

  get: defineRoute({
    method: "get",
    path: "/agents/{id}",
    permission: "agents:read",
    tags: ["Agents"],
    summary: "Get an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
    },
    responses: {
      200: {
        content: { "application/json": { schema: AgentResponseSchema } },
        description: "Agent",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  update: defineRoute({
    method: "patch",
    path: "/agents/{id}",
    permission: "agents:update",
    tags: ["Agents"],
    summary: "Update an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
      body: {
        content: { "application/json": { schema: UpdateAgentBodySchema } },
      },
    },
    responses: {
      200: {
        content: { "application/json": { schema: AgentResponseSchema } },
        description: "Updated agent",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  setTools: defineRoute({
    method: "put",
    path: "/agents/{id}/tools",
    permission: "agents:update",
    tags: ["Agents"],
    summary: "Replace the MCP tools bound to an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
      body: {
        content: {
          "application/json": {
            schema: SetAgentToolsBodyOpenApiSchema,
          },
        },
        required: true,
      },
    },
    responses: {
      200: {
        content: { "application/json": { schema: AgentResponseSchema } },
        description: "Agent with replaced toolIds",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  publish: defineRoute({
    method: "post",
    path: "/agents/{id}/publish",
    permission: "agents:publish",
    tags: ["Agents"],
    summary: "Publish agent to public network directory",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
    },
    responses: {
      200: {
        content: { "application/json": { schema: AgentResponseSchema } },
        description: "Published agent",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  pause: defineRoute({
    method: "post",
    path: "/agents/{id}/pause",
    permission: "agents:pause",
    tags: ["Agents"],
    summary: "Pause agent (remove from directory)",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
    },
    responses: {
      200: {
        content: { "application/json": { schema: AgentResponseSchema } },
        description: "Paused agent",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  listKnocks: defineRoute({
    method: "get",
    path: "/agents/{id}/knocks",
    permission: "agents:manage_trust",
    tags: ["Agents"],
    summary: "List knocks for an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
    },
    responses: {
      200: {
        content: { "application/json": { schema: KnockListResponseSchema } },
        description: "Knock list",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  approveKnock: defineRoute({
    method: "post",
    path: "/knocks/{id}/approve",
    permission: "agents:manage_trust",
    tags: ["Agents"],
    summary: "Approve a knock and create a trust grant",
    request: {
      headers: TenantIdHeaderSchema,
      params: KnockIdParamSchema,
      body: {
        content: { "application/json": { schema: ApproveKnockBodySchema } },
      },
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: successEnvelopeSchema(
              PublicTrustGrantSchema,
              "ApproveKnockResponse",
            ),
          },
        },
        description: "Trust grant created",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  denyKnock: defineRoute({
    method: "post",
    path: "/knocks/{id}/deny",
    permission: "agents:manage_trust",
    tags: ["Agents"],
    summary: "Deny a knock",
    request: {
      headers: TenantIdHeaderSchema,
      params: KnockIdParamSchema,
      body: {
        content: { "application/json": { schema: DenyKnockBodySchema } },
      },
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: successEnvelopeSchema(PublicKnockSchema, "DenyKnockResponse"),
          },
        },
        description: "Knock denied",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  listTrustGrants: defineRoute({
    method: "get",
    path: "/agents/{id}/trust-grants",
    permission: "agents:manage_trust",
    tags: ["Agents"],
    summary: "List trust grants for an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
    },
    responses: {
      200: {
        content: {
          "application/json": { schema: TrustGrantListResponseSchema },
        },
        description: "Trust grants",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  listTranscript: defineRoute({
    method: "get",
    path: "/agents/{id}/transcript",
    permission: "agents:read_transcript",
    tags: ["Agents"],
    summary: "Peer conversation transcript for an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
      query: z.object({
        peerAgentCardUrl: z.string().url().optional(),
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": { schema: TranscriptResponseSchema },
        },
        description: "Conversation threads and transcript entries",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  streamTranscript: defineRoute({
    method: "get",
    path: "/agents/{id}/transcript/stream",
    permission: "agents:read_transcript",
    tags: ["Agents"],
    summary: "Live SSE stream of peer activity for an agent",
    request: {
      headers: TenantIdHeaderSchema,
      params: AgentIdParamSchema,
      query: z.object({
        peerAgentCardUrl: z.string().url().optional(),
      }),
    },
    responses: {
      200: {
        description: "Server-sent events (entry / snapshot / ping)",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  revokeTrustGrant: defineRoute({
    method: "post",
    path: "/trust-grants/{id}/revoke",
    permission: "agents:manage_trust",
    tags: ["Agents"],
    summary: "Revoke a trust grant",
    request: {
      headers: TenantIdHeaderSchema,
      params: GrantIdParamSchema,
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: successEnvelopeSchema(
              PublicTrustGrantSchema,
              "RevokeTrustGrantResponse",
            ),
          },
        },
        description: "Revoked grant",
      },
      ...notFoundError,
      ...tenantScopedErrors,
    },
  }),

  directory: defineRoute({
    method: "get",
    path: "/networks/public/directory",
    public: "Public A2A agent directory (published agents only)",
    tags: ["AgentDirectory"],
    summary: "Search public agent directory",
    request: {
      headers: TenantIdHeaderSchema,
      query: z.object({
        q: z.string().optional(),
        handle: z.string().optional(),
        skill: z.string().optional(),
      }),
    },
    responses: {
      200: {
        content: { "application/json": { schema: DirectoryResponseSchema } },
        description: "Directory results",
      },
      ...tenantScopedErrors,
    },
  }),

  agentRegistry: defineRoute({
    method: "get",
    path: "/agent-registry",
    public: "Alias of the public A2A agent directory",
    tags: ["AgentDirectory"],
    summary: "Alias for public agent directory search",
    request: {
      headers: TenantIdHeaderSchema,
      query: z.object({
        q: z.string().optional(),
        handle: z.string().optional(),
        skill: z.string().optional(),
      }),
    },
    responses: {
      200: {
        content: { "application/json": { schema: DirectoryResponseSchema } },
        description: "Directory results",
      },
      ...tenantScopedErrors,
    },
  }),

  exchangeTrustGrant: defineRoute({
    method: "post",
    path: "/trust/exchange",
    public: "A2A peer exchanges knock credentials for a grant token; authenticates itself",
    tags: ["AgentDirectory"],
    summary: "Exchange knock credentials for a jka_ peer grant token",
    request: {
      headers: TenantIdHeaderSchema,
      body: {
        content: {
          "application/json": { schema: ExchangeTrustGrantBodySchema },
        },
      },
    },
    responses: {
      200: {
        content: { "application/json": { schema: ExchangeResponseSchema } },
        description: "Minted peer credential",
      },
      ...tenantScopedErrors,
    },
  }),
} as const;
