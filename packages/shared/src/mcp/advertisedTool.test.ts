import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advertisedInputSchema,
  pickToolAnnotations,
  pickToolIcons,
  toListedMcpTool,
} from "./advertisedTool.js";

const schema202012 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  $defs: { city: { type: "string", minLength: 1 } },
  properties: {
    location: { $ref: "#/$defs/city" },
    tags: {
      type: "array",
      prefixItems: [{ type: "string" }, { type: "number" }],
      items: false,
    },
  },
  required: ["location"],
  unevaluatedProperties: false,
};

describe("advertised MCP tool metadata", () => {
  it("keeps JSON Schema 2020-12 keywords on the advertised input schema", () => {
    const advertised = advertisedInputSchema(schema202012);
    assert.equal(advertised["$schema"], schema202012.$schema);
    assert.deepEqual(advertised["$defs"], schema202012.$defs);
    assert.equal(advertised["unevaluatedProperties"], false);
    assert.deepEqual(
      (advertised["properties"] as { tags: { prefixItems: unknown } }).tags
        .prefixItems,
      schema202012.properties.tags.prefixItems,
    );
    assert.equal(
      (advertised["properties"] as { location: { $ref: string } }).location.$ref,
      "#/$defs/city",
    );
  });

  it("picks annotation hints and icons and drops unknown fields", () => {
    assert.deepEqual(
      pickToolAnnotations({
        title: "Weather",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        extra: "nope",
      }),
      {
        title: "Weather",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    );
    assert.deepEqual(
      pickToolIcons([
        {
          src: "https://example.com/weather-icon.png",
          mimeType: "image/png",
          sizes: ["48x48"],
          theme: "light",
        },
        { mimeType: "image/png" },
      ]),
      [
        {
          src: "https://example.com/weather-icon.png",
          mimeType: "image/png",
          sizes: ["48x48"],
          theme: "light",
        },
      ],
    );
  });

  it("omits empty optional fields from a tools/list entry", () => {
    assert.deepEqual(
      toListedMcpTool({
        name: "weather__get",
        inputSchema: advertisedInputSchema(schema202012),
        outputSchema: {
          type: "object",
          properties: { temperature: { type: "number" } },
        },
        annotations: { readOnlyHint: true },
        icons: [{ src: "https://example.com/weather-icon.png" }],
      }),
      {
        name: "weather__get",
        inputSchema: schema202012,
        outputSchema: {
          type: "object",
          properties: { temperature: { type: "number" } },
        },
        annotations: { readOnlyHint: true },
        icons: [{ src: "https://example.com/weather-icon.png" }],
      },
    );
  });
});
