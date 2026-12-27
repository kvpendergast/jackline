import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyDownstreamMcpProtocol,
  decodeMcpHeaderValue,
  encodeMcpHeaderValue,
  validateModernHeaders,
} from "./mcpHttp.js";
import { MCP_ERROR_HEADER_MISMATCH } from "./mcpProtocol.js";

describe("MCP header encoding", () => {
  it("leaves plain ASCII values unchanged", () => {
    assert.equal(encodeMcpHeaderValue("get_weather"), "get_weather");
    assert.equal(decodeMcpHeaderValue("get_weather"), "get_weather");
  });

  it("encodes non-ASCII names with the base64 sentinel", () => {
    const encoded = encodeMcpHeaderValue("Hello, 世界");
    assert.equal(encoded.startsWith("=?base64?"), true);
    assert.equal(decodeMcpHeaderValue(encoded), "Hello, 世界");
  });
});

describe("validateModernHeaders", () => {
  const request = {
    jsonrpc: "2.0" as const,
    id: 1,
    method: "tools/list",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  };
  const meta = {
    protocolVersion: "2026-07-28",
    clientCapabilities: {},
  };

  it("accepts matching Mcp-Method and protocol version headers", () => {
    const headers = new Headers({
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    });
    assert.equal(validateModernHeaders(headers, request, meta), null);
  });

  it("rejects a tools/list body sent with Mcp-Method tools/call", () => {
    const headers = new Headers({
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
    });
    const failure = validateModernHeaders(headers, request, meta);
    assert.ok(failure);
    assert.equal(failure.code, MCP_ERROR_HEADER_MISMATCH);
    assert.match(failure.message, /Mcp-Method/);
  });

  it("requires Mcp-Name on tools/call", () => {
    const call = {
      jsonrpc: "2.0" as const,
      id: 2,
      method: "tools/call",
      params: {
        name: "echo",
        _meta: request.params._meta,
      },
    };
    const headers = new Headers({
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
    });
    const failure = validateModernHeaders(headers, call, meta);
    assert.ok(failure);
    assert.match(failure.message, /Mcp-Name/);
  });
});

describe("classifyDownstreamMcpProtocol", () => {
  it("reads the 2026-07-28 client from the protocol header", () => {
    const classified = classifyDownstreamMcpProtocol(
      new Headers({ "mcp-protocol-version": "2026-07-28" }),
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
    );
    assert.deepEqual(classified, {
      era: "modern",
      protocolVersion: "2026-07-28",
    });
  });

  it("reads a legacy initialize protocolVersion", () => {
    const classified = classifyDownstreamMcpProtocol(new Headers(), {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    });
    assert.deepEqual(classified, {
      era: "legacy",
      protocolVersion: "2025-11-25",
    });
  });

  it("treats a missing version as legacy with a null version", () => {
    const classified = classifyDownstreamMcpProtocol(new Headers(), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
    });
    assert.deepEqual(classified, { era: "legacy", protocolVersion: null });
  });
});
