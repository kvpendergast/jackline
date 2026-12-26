import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { recordExpectedIssuer } from "./recordIssuer.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("recordExpectedIssuer", () => {
  it("records the MCP metadata issuer and iss advertisement", async () => {
    const fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url === "https://mcp.example.com/.well-known/oauth-protected-resource") {
        return json({
          resource: "https://mcp.example.com",
          authorization_servers: ["https://auth.example.com"],
        });
      }
      if (url === "https://auth.example.com/.well-known/oauth-authorization-server") {
        return json({
          issuer: "https://auth.example.com",
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
          authorization_response_iss_parameter_supported: true,
        });
      }
      return new Response("nf", { status: 404 });
    }) as typeof fetch;

    const recorded = await recordExpectedIssuer({
      kind: "mcp",
      baseUrl: "https://mcp.example.com",
      authorizeUrl: "https://auth.example.com/authorize",
      fetch,
    });
    assert.equal(recorded.expectedIssuer, "https://auth.example.com");
    assert.equal(recorded.issParameterSupported, true);
  });

  it("falls back to authorize-URL AS metadata for catalog OAuth", async () => {
    const fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url === "https://accounts.example.com/.well-known/openid-configuration") {
        return json({
          issuer: "https://accounts.example.com",
          authorization_endpoint: "https://accounts.example.com/o/oauth2/auth",
          token_endpoint: "https://accounts.example.com/token",
        });
      }
      return new Response("nf", { status: 404 });
    }) as typeof fetch;

    const recorded = await recordExpectedIssuer({
      kind: "api",
      baseUrl: "https://gmail.example.com",
      authorizeUrl: "https://accounts.example.com/o/oauth2/auth",
      fetch,
    });
    assert.equal(recorded.expectedIssuer, "https://accounts.example.com");
    assert.equal(recorded.issParameterSupported, false);
  });

  it("records a null issuer when metadata cannot be fetched", async () => {
    const fetch = (async () => new Response("nf", { status: 404 })) as typeof fetch;
    const recorded = await recordExpectedIssuer({
      kind: "mcp",
      baseUrl: "https://mcp.example.com",
      authorizeUrl: "https://auth.example.com/authorize",
      fetch,
    });
    assert.equal(recorded.expectedIssuer, null);
    assert.equal(recorded.issParameterSupported, false);
  });
});
