import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  elicitationChoices,
  firstFormElicitation,
  isInputRequiredResult,
  readInputRequests,
} from "./inputRequired.js";
import { clientSupportsFormElicitation } from "./mcpHttp.js";

describe("inputRequired helpers", () => {
  it("detects Google-shaped input_required results", () => {
    assert.equal(
      isInputRequiredResult({
        resultType: "input_required",
        inputRequests: {},
      }),
      true,
    );
    assert.equal(isInputRequiredResult({ resultType: "complete" }), false);
  });

  it("reads the approval_choice form elicitation", () => {
    const requests = readInputRequests({
      approval_choice: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "Allow send?",
          requestedSchema: {
            type: "object",
            properties: {
              approval_choice: {
                type: "string",
                enum: ["ALLOW_ONCE", "DENY_ONCE"],
                enumNames: ["Allow once", "Don't allow"],
              },
            },
          },
        },
      },
    });
    const form = firstFormElicitation(requests);
    assert.ok(form);
    assert.equal(form.key, "approval_choice");
    assert.deepEqual(elicitationChoices(form.requestedSchema), [
      { value: "ALLOW_ONCE", label: "Allow once" },
      { value: "DENY_ONCE", label: "Don't allow" },
    ]);
  });

  it("treats empty elicitation capability as form support", () => {
    assert.equal(clientSupportsFormElicitation({ elicitation: {} }), true);
    assert.equal(
      clientSupportsFormElicitation({ elicitation: { form: {} } }),
      true,
    );
    assert.equal(clientSupportsFormElicitation({}), false);
  });
});
