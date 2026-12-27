import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mcpProtocolLogFields } from "./protocolLogFields.js";

describe("mcpProtocolLogFields", () => {
  it("records the downstream client version and era", () => {
    assert.deepEqual(
      mcpProtocolLogFields({
        clientProtocolVersion: "2026-07-28",
        clientProtocolEra: "modern",
      }),
      {
        clientProtocolVersion: "2026-07-28",
        clientProtocolEra: "modern",
      },
    );
  });

  it("records the negotiated upstream version and server id on tool calls", () => {
    assert.deepEqual(
      mcpProtocolLogFields({
        clientProtocolVersion: "2025-11-25",
        clientProtocolEra: "legacy",
        serverId: "00000000-0000-4000-8000-000000000010",
        upstreamProtocolVersion: "2026-07-28",
        upstreamProtocolEra: "modern",
      }),
      {
        clientProtocolVersion: "2025-11-25",
        clientProtocolEra: "legacy",
        serverId: "00000000-0000-4000-8000-000000000010",
        upstreamProtocolVersion: "2026-07-28",
        upstreamProtocolEra: "modern",
      },
    );
  });
});
