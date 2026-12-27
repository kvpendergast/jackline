import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advertisedCapabilityPaths,
  implementedUpstreamClientCapabilities,
  missingCapabilityMessage,
  UPSTREAM_CLIENT_CAPABILITY_HANDLERS,
} from "./clientCapabilities.js";
import { modernRequestMeta } from "./mcpHttp.js";
import { MCP_PROTOCOL_2026_07_28 } from "./mcpProtocol.js";

describe("upstream client capabilities", () => {
  it("advertises only capabilities that have an end-to-end handler", () => {
    for (const [version, handlers] of Object.entries(
      UPSTREAM_CLIENT_CAPABILITY_HANDLERS,
    )) {
      const advertised = advertisedCapabilityPaths(
        implementedUpstreamClientCapabilities(version),
      );
      for (const path of advertised) {
        assert.equal(
          handlers.has(path),
          true,
          `${version} advertised ${path} without a handler`,
        );
      }
    }
  });

  it("does not advertise url-mode elicitation until a handler exists", () => {
    const advertised = implementedUpstreamClientCapabilities(
      MCP_PROTOCOL_2026_07_28,
    );
    assert.deepEqual(advertised, { elicitation: { form: {} } });
    assert.equal(
      UPSTREAM_CLIENT_CAPABILITY_HANDLERS[MCP_PROTOCOL_2026_07_28]?.has(
        "elicitation.url",
      ),
      false,
    );
  });

  it("modernRequestMeta defaults to the implemented capability set", () => {
    const meta = modernRequestMeta({
      clientInfo: { name: "jackline-gateway", version: "0" },
    });
    assert.deepEqual(meta["io.modelcontextprotocol/clientCapabilities"], {
      elicitation: { form: {} },
    });
  });

  it("names the missing capability from a -32021 payload", () => {
    assert.equal(
      missingCapabilityMessage({
        requiredCapabilities: { elicitation: { form: {} } },
      }),
      "Upstream requires client capability elicitation.form, which this connection did not declare.",
    );
  });
});
