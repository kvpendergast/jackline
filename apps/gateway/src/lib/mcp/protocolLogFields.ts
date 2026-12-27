import type { McpProtocolEra } from "@jackline/shared";

export type McpProtocolLogFields = {
  clientProtocolVersion: string | null;
  clientProtocolEra: McpProtocolEra | null;
  serverId?: string | null;
  upstreamProtocolVersion?: string | null;
  upstreamProtocolEra?: McpProtocolEra | null;
};

/** Structured ids-only fields for gateway request / tool-call logs. */
export function mcpProtocolLogFields(
  input: McpProtocolLogFields,
): Record<string, string | null> {
  const fields: Record<string, string | null> = {
    clientProtocolVersion: input.clientProtocolVersion,
    clientProtocolEra: input.clientProtocolEra,
  };
  if (input.serverId !== undefined) fields["serverId"] = input.serverId;
  if (input.upstreamProtocolVersion !== undefined) {
    fields["upstreamProtocolVersion"] = input.upstreamProtocolVersion;
  }
  if (input.upstreamProtocolEra !== undefined) {
    fields["upstreamProtocolEra"] = input.upstreamProtocolEra;
  }
  return fields;
}
