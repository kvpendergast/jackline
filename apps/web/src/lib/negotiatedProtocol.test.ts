import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatNegotiatedProtocol } from "./negotiatedProtocol";

describe("formatNegotiatedProtocol", () => {
  it("shows the version and era for MCP servers", () => {
    assert.equal(
      formatNegotiatedProtocol({
        kind: "mcp",
        lastNegotiatedProtocolVersion: "2026-07-28",
        lastNegotiatedProtocolEra: "modern",
      }),
      "2026-07-28 (modern)",
    );
  });

  it("shows an em dash before the first MCP connect and for API servers", () => {
    assert.equal(
      formatNegotiatedProtocol({
        kind: "mcp",
        lastNegotiatedProtocolVersion: null,
        lastNegotiatedProtocolEra: null,
      }),
      "—",
    );
    assert.equal(
      formatNegotiatedProtocol({
        kind: "api",
        lastNegotiatedProtocolVersion: "2026-07-28",
        lastNegotiatedProtocolEra: "modern",
      }),
      "—",
    );
  });
});
