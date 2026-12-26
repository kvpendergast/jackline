/**
 * MCP tool fields Jackline re-advertises to clients.
 *
 * The TypeScript SDK's `registerTool` only accepts Zod schemas and does not
 * expose `icons`. Proxies therefore keep the upstream JSON Schema and metadata
 * and emit them from `tools/list` unchanged (aside from Jackline namespacing
 * and optional account-argument injection).
 */

export const DEFAULT_TOOL_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: true,
};

export type McpToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type McpToolIcon = {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: "light" | "dark";
};

export type AdvertisedMcpTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  icons?: McpToolIcon[];
};

export function asJsonSchemaObject(
  schema: unknown,
): Record<string, unknown> | undefined {
  if (schema == null || typeof schema !== "object" || Array.isArray(schema)) {
    return undefined;
  }
  return schema as Record<string, unknown>;
}

export function advertisedInputSchema(schema: unknown): Record<string, unknown> {
  return asJsonSchemaObject(schema) ?? { ...DEFAULT_TOOL_INPUT_SCHEMA };
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** Keep only MCP ToolAnnotations hints; drop unknown keys. */
export function pickToolAnnotations(
  value: unknown,
): McpToolAnnotations | undefined {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  const annotations: McpToolAnnotations = {};
  const title = optionalString(row["title"]);
  if (title) annotations.title = title;
  const readOnlyHint = optionalBoolean(row["readOnlyHint"]);
  if (readOnlyHint !== undefined) annotations.readOnlyHint = readOnlyHint;
  const destructiveHint = optionalBoolean(row["destructiveHint"]);
  if (destructiveHint !== undefined) {
    annotations.destructiveHint = destructiveHint;
  }
  const idempotentHint = optionalBoolean(row["idempotentHint"]);
  if (idempotentHint !== undefined) annotations.idempotentHint = idempotentHint;
  const openWorldHint = optionalBoolean(row["openWorldHint"]);
  if (openWorldHint !== undefined) annotations.openWorldHint = openWorldHint;
  return Object.keys(annotations).length > 0 ? annotations : undefined;
}

function pickIcon(value: unknown): McpToolIcon | undefined {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  const src = optionalString(row["src"]);
  if (!src) return undefined;
  const icon: McpToolIcon = { src };
  const mimeType = optionalString(row["mimeType"]);
  if (mimeType) icon.mimeType = mimeType;
  if (Array.isArray(row["sizes"])) {
    const sizes = row["sizes"].filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    if (sizes.length > 0) icon.sizes = sizes;
  }
  if (row["theme"] === "light" || row["theme"] === "dark") {
    icon.theme = row["theme"];
  }
  return icon;
}

export function pickToolIcons(value: unknown): McpToolIcon[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const icons = value.flatMap((item) => {
    const icon = pickIcon(item);
    return icon ? [icon] : [];
  });
  return icons.length > 0 ? icons : undefined;
}

export function pickToolTitle(value: unknown): string | undefined {
  return optionalString(value);
}

/** JSON-RPC `tools/list` entry with undefined optional fields omitted. */
export function toListedMcpTool(tool: AdvertisedMcpTool): AdvertisedMcpTool {
  const listed: AdvertisedMcpTool = {
    name: tool.name,
    inputSchema: tool.inputSchema,
  };
  if (tool.title) listed.title = tool.title;
  if (tool.description) listed.description = tool.description;
  if (tool.outputSchema) listed.outputSchema = tool.outputSchema;
  if (tool.annotations) listed.annotations = tool.annotations;
  if (tool.icons) listed.icons = tool.icons;
  return listed;
}
