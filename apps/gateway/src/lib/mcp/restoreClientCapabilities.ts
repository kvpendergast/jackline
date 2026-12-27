import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  clientSupportsFormElicitation,
  isRecord,
} from "@jackline/shared";

/**
 * The MCP SDK records client capabilities only during initialize. This gateway
 * creates a fresh Server per HTTP request, so restore the capabilities captured
 * from initialize (legacy) or modern `_meta` before tools/call.
 */
export function restoreClientCapabilities(
  server: McpServer,
  capabilities: Record<string, unknown>,
): void {
  const normalized: Record<string, unknown> = { ...capabilities };
  if (clientSupportsFormElicitation(capabilities)) {
    const elicitation = isRecord(capabilities["elicitation"])
      ? { ...capabilities["elicitation"] }
      : {};
    if (!isRecord(elicitation["form"])) elicitation["form"] = {};
    normalized["elicitation"] = elicitation;
  }
  // Adapter shim: SDK has no public setter for capabilities on a new Server.
  (
    server.server as unknown as {
      _clientCapabilities: Record<string, unknown>;
    }
  )._clientCapabilities = normalized;
}
