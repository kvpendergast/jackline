import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { advertisedInputSchema } from "@jackline/shared";
import { jsonSchemaToZod, passthroughArgsSchema } from "./jsonSchemaToZod.js";

const schema202012 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  $defs: { city: { type: "string" } },
  properties: { location: { $ref: "#/$defs/city" } },
  required: ["location"],
  unevaluatedProperties: false,
};

describe("jsonSchemaToZod", () => {
  it("falls back to passthrough when Zod cannot convert 2020-12 keywords", () => {
    const converted = jsonSchemaToZod(schema202012);
    assert.equal(converted, passthroughArgsSchema);
  });

  it("does not change the original schema advertised to clients", () => {
    jsonSchemaToZod(schema202012);
    assert.deepEqual(advertisedInputSchema(schema202012), schema202012);
  });
});
