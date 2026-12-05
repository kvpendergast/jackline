import { z } from "@hono/zod-openapi";
import { defineRoute } from "../../lib/authz/routeAccess.js";
import { successEnvelopeSchema } from "../../lib/http/envelope.js";

const HealthDataSchema = z
  .strictObject({
    ok: z.literal(true),
  })
  .openapi("HealthData");

const HealthResponseSchema = successEnvelopeSchema(
  HealthDataSchema,
  "HealthResponse",
);

const get = defineRoute({
  method: "get",
  path: "/health",
  public: "Liveness probe; no data",
  tags: ["System"],
  summary: "Liveness probe",
  responses: {
    200: {
      description: "OK",
      content: {
        "application/json": {
          schema: HealthResponseSchema,
        },
      },
    },
  },
});

export const healthRoutes = { get } as const;
