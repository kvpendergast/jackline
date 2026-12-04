import type { RouteHandler } from "@hono/zod-openapi";
import type { JacklineEnv } from "../../lib/http/env.js";
import { okEnvelope } from "../../lib/http/envelope.js";
import { Member } from "./resource.js";

function actorFrom(auth: JacklineEnv["Variables"]["tenantContext"]["auth"]) {
  return {
    userId: auth.userId,
    role: auth.membership.role,
    team: auth.membership.team,
  };
}

const updateRole: RouteHandler<
  typeof Member.routes.updateRole,
  JacklineEnv
> = async (c) => {
  const { auth, log, requestId } = c.get("tenantContext");
  const { membershipId } = c.req.valid("param");
  const body = c.req.valid("json");
  const result = await Member.services.updateRole(
    log,
    { tenantId: auth.tenantId, requestId, actor: actorFrom(auth) },
    membershipId,
    body,
  );
  if (result.isErr()) throw result.error;
  return c.json(okEnvelope(result.value), 200);
};

const remove: RouteHandler<typeof Member.routes.remove, JacklineEnv> = async (
  c,
) => {
  const { auth, log, requestId } = c.get("tenantContext");
  const { membershipId } = c.req.valid("param");
  const result = await Member.services.remove(
    log,
    { tenantId: auth.tenantId, requestId, actor: actorFrom(auth) },
    membershipId,
  );
  if (result.isErr()) throw result.error;
  return c.json(okEnvelope(result.value), 200);
};

export const memberHandlers = { updateRole, remove } as const;
