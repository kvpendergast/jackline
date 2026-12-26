import { z } from "zod";

/** Fallback when upstream schema is missing or cannot be converted. */
export const passthroughArgsSchema = z.object({}).passthrough();

/**
 * Convert an MCP tool JSON Schema into a Zod schema for tools/call validation.
 * Advertised tools/list schemas keep the original JSON Schema; this conversion
 * is best-effort and falls back to passthrough on unsupported 2020-12 shapes.
 */
export function jsonSchemaToZod(schema: unknown): z.ZodType {
  if (schema == null || typeof schema !== "object") {
    return passthroughArgsSchema;
  }

  try {
    return z.fromJSONSchema(schema as Record<string, unknown>, {
      defaultTarget: "draft-7",
    });
  } catch {
    return passthroughArgsSchema;
  }
}
