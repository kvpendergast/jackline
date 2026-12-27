import type { PublicServer } from "@jackline/shared";

/** Admin UI label for the last MCP version negotiated with an upstream. */
export function formatNegotiatedProtocol(
  server: Pick<
    PublicServer,
    "kind" | "lastNegotiatedProtocolVersion" | "lastNegotiatedProtocolEra"
  >,
): string {
  if (server.kind !== "mcp") return "—";
  if (!server.lastNegotiatedProtocolVersion) return "—";
  if (server.lastNegotiatedProtocolEra) {
    return `${server.lastNegotiatedProtocolVersion} (${server.lastNegotiatedProtocolEra})`;
  }
  return server.lastNegotiatedProtocolVersion;
}
