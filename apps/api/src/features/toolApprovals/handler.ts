import type { RouteHandler } from "@hono/zod-openapi";
import type { JacklineEnv } from "../../lib/http/env.js";
import { okEnvelope } from "../../lib/http/envelope.js";
import { toolApprovalRoutes } from "./route.js";
import { toolApprovalServices } from "./service.js";

const list: RouteHandler<typeof toolApprovalRoutes.list, JacklineEnv> = async (
  c,
) => {
  const { auth, log } = c.get("tenantContext");
  const result = await toolApprovalServices.list(log, auth.tenantId, auth.userId);
  if (result.isErr()) throw result.error;
  return c.json(okEnvelope(result.value), 200);
};

const get: RouteHandler<typeof toolApprovalRoutes.get, JacklineEnv> = async (
  c,
) => {
  const { auth, log } = c.get("tenantContext");
  const { id } = c.req.valid("param");
  const result = await toolApprovalServices.get(
    log,
    auth.tenantId,
    auth.userId,
    id,
  );
  if (result.isErr()) throw result.error;
  return c.json(okEnvelope(result.value), 200);
};

const decide: RouteHandler<typeof toolApprovalRoutes.decide, JacklineEnv> = async (
  c,
) => {
  const { auth, log } = c.get("tenantContext");
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const result = await toolApprovalServices.decide(
    log,
    auth.tenantId,
    auth.userId,
    id,
    body,
  );
  if (result.isErr()) throw result.error;
  return c.json(okEnvelope(result.value), 200);
};

export const toolApprovalHandlers = {
  list,
  get,
  decide,
} as const;
