import type { Connection } from "@jackline/db";
import type { HttpObservabilityEnv, HttpRequestContext } from "@jackline/observability";
import type { Logger } from "pino";

export type GatewayConnectionContext = {
  requestId: string;
  connection: Connection;
  tenantId: string;
  secretId: string;
  /** Optional caller-supplied reason stored on audit events (e.g. A2A peer). */
  auditReason: string | null;
  log: Logger;
  clientProtocolVersion: string | null;
  clientProtocolEra: "modern" | "legacy" | null;
  upstreamProtocolVersion: string | null;
  upstreamProtocolEra: "modern" | "legacy" | null;
};

export type GatewayEnv = HttpObservabilityEnv & {
  Variables: HttpObservabilityEnv["Variables"] & {
    gatewayContext: GatewayConnectionContext;
  };
};

export type { HttpRequestContext };
