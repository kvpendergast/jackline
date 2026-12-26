import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  toListedMcpTool,
  type AdvertisedMcpTool,
} from "@jackline/shared";

/**
 * Replace the SDK tools/list handler so clients see upstream JSON Schema,
 * outputSchema, annotations, and icons. `registerTool` would otherwise
 * re-serialize Zod and drop those fields.
 */
export function advertiseMcpTools(
  server: McpServer,
  tools: AdvertisedMcpTool[],
  isEnabled: (name: string) => boolean = () => true,
): void {
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools
      .filter((tool) => isEnabled(tool.name))
      .map((tool) => toListedMcpTool(tool)),
  }));
}
