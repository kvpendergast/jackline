import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAuditPayloadColumns } from "./auditPayload.js";

const toolArgs = { to: "someone@acme.example", body: "quarterly numbers" };
const toolResult = {
  content: [{ type: "text", text: "secret upstream document" }],
  isError: false,
};

describe("buildAuditPayloadColumns", () => {
  it("keeps only metadata when capture is off", () => {
    const columns = buildAuditPayloadColumns({ toolArgs, toolResult }, false);
    assert.equal(columns.requestArgs, null);
    assert.deepEqual(columns.responseBody, {
      payloadCaptured: false,
      argsBytes: Buffer.byteLength(JSON.stringify(toolArgs)),
      resultBytes: Buffer.byteLength(JSON.stringify(toolResult)),
      resultIsError: false,
    });
    const serialized = JSON.stringify(columns);
    assert.ok(!serialized.includes("acme.example"));
    assert.ok(!serialized.includes("secret upstream document"));
  });

  it("keeps Jackline error details without the arguments when capture is off", () => {
    const details = { isError: true, code: "UPSTREAM_ERROR", message: "boom" };
    const columns = buildAuditPayloadColumns({ toolArgs, details }, false);
    assert.equal(columns.requestArgs, null);
    assert.deepEqual(columns.responseBody, {
      ...details,
      payloadCaptured: false,
      argsBytes: Buffer.byteLength(JSON.stringify(toolArgs)),
    });
  });

  it("stores details as-is when there is no tool payload", () => {
    const details = { code: "RATE_LIMITED", retryAfterSeconds: 30 };
    assert.deepEqual(buildAuditPayloadColumns({ details }, false), {
      requestArgs: null,
      responseBody: details,
    });
  });

  it("stores raw payloads when capture is on", () => {
    const columns = buildAuditPayloadColumns({ toolArgs, toolResult }, true);
    assert.deepEqual(columns.requestArgs, toolArgs);
    assert.deepEqual(columns.responseBody, toolResult);
  });

  it("truncates large captured payloads", () => {
    const big = { text: "x".repeat(40_000) };
    const columns = buildAuditPayloadColumns({ toolArgs: big }, true);
    const stored = columns.requestArgs as { truncated: boolean; originalBytes: number };
    assert.equal(stored.truncated, true);
    assert.ok(stored.originalBytes > 40_000);
  });
});
