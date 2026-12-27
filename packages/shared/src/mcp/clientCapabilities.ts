import { isRecord, MCP_PROTOCOL_2026_07_28 } from "./mcpProtocol.js";

/**
 * Client capabilities Jackline implements end-to-end when talking upstream.
 * A capability may be advertised only when a handler exists for that version.
 *
 * - elicitation.form: 2026-07-28 MRTR passthrough / legacy relay / approval fallback
 * - elicitation.url: not implemented for upstream InputRequiredResult yet
 */
export const UPSTREAM_CLIENT_CAPABILITY_HANDLERS: Record<
  string,
  ReadonlySet<string>
> = {
  [MCP_PROTOCOL_2026_07_28]: new Set(["elicitation.form"]),
};

export function implementedUpstreamClientCapabilities(
  protocolVersion: string = MCP_PROTOCOL_2026_07_28,
): Record<string, unknown> {
  const handlers = UPSTREAM_CLIENT_CAPABILITY_HANDLERS[protocolVersion];
  if (!handlers) return {};
  const capabilities: Record<string, unknown> = {};
  if (handlers.has("elicitation.form") || handlers.has("elicitation.url")) {
    const elicitation: Record<string, unknown> = {};
    if (handlers.has("elicitation.form")) elicitation["form"] = {};
    if (handlers.has("elicitation.url")) elicitation["url"] = {};
    capabilities["elicitation"] = elicitation;
  }
  return capabilities;
}

export function advertisedCapabilityPaths(
  capabilities: Record<string, unknown>,
): string[] {
  const paths: string[] = [];
  for (const [key, value] of Object.entries(capabilities)) {
    if (isRecord(value) && Object.keys(value).length > 0) {
      for (const nested of Object.keys(value)) {
        paths.push(`${key}.${nested}`);
      }
    } else {
      paths.push(key);
    }
  }
  return paths.sort();
}

export function missingCapabilityMessage(input: {
  requiredCapabilities?: unknown;
  upstreamMessage?: string;
}): string {
  const names = capabilityNames(input.requiredCapabilities);
  if (names.length > 0) {
    return `Upstream requires client capability ${names.join(", ")}, which this connection did not declare.`;
  }
  if (input.upstreamMessage?.trim()) {
    return `Upstream requires a client capability that was not declared: ${input.upstreamMessage.trim()}`;
  }
  return "Upstream requires a client capability that was not declared.";
}

function capabilityNames(value: unknown): string[] {
  if (!isRecord(value)) return [];
  const names: string[] = [];
  for (const [key, nested] of Object.entries(value)) {
    if (isRecord(nested) && Object.keys(nested).length > 0) {
      for (const child of Object.keys(nested)) {
        names.push(`${key}.${child}`);
      }
    } else {
      names.push(key);
    }
  }
  return names;
}
