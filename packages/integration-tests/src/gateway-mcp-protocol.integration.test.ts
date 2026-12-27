import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
  MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import {
  gatewayMcpAsVersion,
  handshakeGatewayMcp,
  isModernMcpProtocolVersion,
  mcpProtocolVersionsUnderTest,
  readGatewayMcpPayload,
  skipMcpProtocolMatrixInCoreSuite,
} from "./helpers/mcpProtocolClient.js";
import { startMockVersionedUpstreamMcp } from "./helpers/mockVersionedUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

type JsonRpcBody = {
  result?: {
    protocolVersion?: string;
    supportedVersions?: string[];
    tools?: Array<{ name?: string }>;
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
};

function asRpc(body: unknown): JsonRpcBody {
  return body != null && typeof body === "object" ? (body as JsonRpcBody) : {};
}

if (skipMcpProtocolMatrixInCoreSuite()) {
  describe("gateway MCP protocol revisions", () => {
    it("runs in the CI protocol matrix step", { skip: true }, () => {});
  });
} else {
  const versions = mcpProtocolVersionsUnderTest();
  assert.ok(
    versions.length > 0,
    "MCP_SUPPORTED_PROTOCOL_VERSIONS must list at least one revision",
  );
  for (const version of versions) {
    assert.equal(
      (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version),
      true,
      `${version} must come from MCP_SUPPORTED_PROTOCOL_VERSIONS`,
    );
  }

  for (const version of versions) {
    describe(`gateway MCP protocol ${version}`, () => {
      const stops: Array<() => Promise<void>> = [];

      after(async () => {
        for (const stop of stops) await stop();
      });

      it("completes initialize or server/discover for a client speaking this revision", async () => {
        const client = await createApiClient();
        const { tenantId } = await createAuthenticatedAdmin(
          client,
          `mcp-hs-${version}`,
        );
        const access = await provisionInteractiveMcpAccess(
          client,
          tenantId,
          `mcp-hs-${version}`,
        );

        const handshake = await handshakeGatewayMcp(
          client,
          access.gatewayToken,
          version,
        );
        assert.equal(handshake.status, 200, handshake.text);
        const rpc = asRpc(handshake.body);
        assert.equal(rpc.error, undefined, handshake.text);

        if (isModernMcpProtocolVersion(version)) {
          assert.equal(
            rpc.result?.supportedVersions?.includes(version),
            true,
            handshake.text,
          );
        } else {
          assert.equal(rpc.result?.protocolVersion, version, handshake.text);
        }
      });

      it("lists policy-allowed tools for a client speaking this revision", async () => {
        const client = await createApiClient();
        const { tenantId } = await createAuthenticatedAdmin(
          client,
          `mcp-list-${version}`,
        );
        const access = await provisionInteractiveMcpAccess(
          client,
          tenantId,
          `mcp-list-${version}`,
        );

        await handshakeGatewayMcp(client, access.gatewayToken, version);

        const listed = await readGatewayMcpPayload(
          await gatewayMcpAsVersion(
            client,
            access.gatewayToken,
            version,
            2,
            "tools/list",
          ),
        );
        assert.equal(listed.status, 200, listed.text);
        const rpc = asRpc(listed.body);
        assert.equal(rpc.error, undefined, listed.text);
        assert.equal(
          rpc.result?.tools?.some((tool) => tool.name === access.mcpToolName),
          true,
          listed.text,
        );
      });

      it("proxies tools/call to an upstream that only supports this revision", async () => {
        const mock = await startMockVersionedUpstreamMcp({
          protocolVersion: version,
          toolName: "echo",
        });
        stops.push(mock.stop);

        const client = await createApiClient();
        const { tenantId } = await createAuthenticatedAdmin(
          client,
          `mcp-call-${version}`,
        );
        const access = await provisionInteractiveMcpAccess(
          client,
          tenantId,
          `mcp-call-${version}`,
          {
            baseUrl: mock.baseUrl,
            toolName: "echo",
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
            },
          },
        );

        await handshakeGatewayMcp(client, access.gatewayToken, version);

        const called = await readGatewayMcpPayload(
          await gatewayMcpAsVersion(
            client,
            access.gatewayToken,
            version,
            3,
            "tools/call",
            {
              name: access.mcpToolName,
              arguments: { message: version },
            },
          ),
        );
        assert.equal(called.status, 200, called.text);
        assert.match(called.text, new RegExp(`echo:${version}`));
        assert.equal(
          mock.negotiatedVersion(),
          version,
          `gateway should negotiate down to ${version}; saw ${mock.negotiatedVersion()} after methods ${mock.methods().join(",")}`,
        );
        if (!isModernMcpProtocolVersion(version)) {
          assert.equal(
            mock.methods().includes("initialize"),
            true,
            "legacy upstream must be reached through initialize",
          );
        } else {
          assert.equal(
            mock.methods().includes("server/discover"),
            true,
            "modern upstream must be reached through server/discover",
          );
        }
      });

      it("returns an error for an unknown tool on this revision", async () => {
        const client = await createApiClient();
        const { tenantId } = await createAuthenticatedAdmin(
          client,
          `mcp-err-${version}`,
        );
        const access = await provisionInteractiveMcpAccess(
          client,
          tenantId,
          `mcp-err-${version}`,
        );

        await handshakeGatewayMcp(client, access.gatewayToken, version);

        const missing = await readGatewayMcpPayload(
          await gatewayMcpAsVersion(
            client,
            access.gatewayToken,
            version,
            4,
            "tools/call",
            {
              name: "missing__tool",
              arguments: {},
            },
          ),
        );
        const rpc = asRpc(missing.body);
        const failed =
          missing.status >= 400 ||
          rpc.error != null ||
          rpc.result?.isError === true;
        assert.equal(failed, true, missing.text);

        if (isModernMcpProtocolVersion(version)) {
          const unsupported = await readGatewayMcpPayload(
            await client.gatewayMcp(
              access.gatewayToken,
              {
                jsonrpc: "2.0",
                id: 5,
                method: "tools/list",
                params: {
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "1900-01-01",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": {
                      name: "integration",
                      version: "0",
                    },
                  },
                },
              },
              {
                "mcp-protocol-version": "1900-01-01",
                "mcp-method": "tools/list",
              },
            ),
          );
          assert.equal(unsupported.status, 400, unsupported.text);
          assert.equal(
            asRpc(unsupported.body).error?.code,
            MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
          );
        }
      });

      it("rejects missing gateway credentials for this revision", async () => {
        const client = await createApiClient();
        const { tenantId } = await createAuthenticatedAdmin(
          client,
          `mcp-auth-${version}`,
        );
        const access = await provisionInteractiveMcpAccess(
          client,
          tenantId,
          `mcp-auth-${version}`,
        );

        const unauthenticated = await fetch(`${client.gatewayUrl}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": version,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: isModernMcpProtocolVersion(version)
              ? "server/discover"
              : "initialize",
            params: isModernMcpProtocolVersion(version)
              ? {}
              : {
                  protocolVersion: version,
                  capabilities: {},
                  clientInfo: { name: "integration", version: "0" },
                },
          }),
        });
        assert.equal(unauthenticated.status, 401);

        const badToken = await gatewayMcpAsVersion(
          client,
          "jackline_mcp_not_a_real_token",
          version,
          2,
          "tools/list",
        );
        assert.equal(badToken.status, 401);

        await handshakeGatewayMcp(client, access.gatewayToken, version);
        const allowed = await gatewayMcpAsVersion(
          client,
          access.gatewayToken,
          version,
          3,
          "tools/list",
        );
        assert.equal(allowed.ok, true, await allowed.text());
      });
    });
  }
}
