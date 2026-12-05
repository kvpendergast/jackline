import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, describe, it } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { formatMcpToolName } from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

/**
 * Multi-account upstream whose provider rejects one account's tokens even
 * after a successful refresh (the shape of a Workspace account refused by a
 * hosted MCP server). Verifies the gateway:
 * - sends each account's own bearer on the first attempt *and* on the retry;
 * - reports "rejected a freshly refreshed token" with the upstream's message,
 *   not "expired or revoked", when the refresh worked;
 * - still asks for a reconnect (-32042) when the refresh itself is refused.
 */

const GOOGLE_401 =
  "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.";

function idToken(email: string, sub: string): string {
  const payload = Buffer.from(JSON.stringify({ email, sub })).toString("base64url");
  return `header.${payload}.sig`;
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address == null || typeof address === "string") {
        reject(new Error("failed to bind"));
        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

/** code-<who> → <who>@example.com */
function whoFrom(value: string): "work" | "personal" | "dead" {
  if (value.includes("personal")) return "personal";
  if (value.includes("dead")) return "dead";
  return "work";
}

describe("upstream auth retry with multiple accounts", () => {
  let stopToken: Server | undefined;
  let stopMcp: Server | undefined;
  const refreshGrants: string[] = [];
  /** Bearer of every upstream tools/call, in order. */
  const toolCallBearers: string[] = [];
  let mintCounter = 0;

  after(async () => {
    await new Promise<void>((resolve) => stopToken?.close(() => resolve()));
    await new Promise<void>((resolve) => stopMcp?.close(() => resolve()));
  });

  it("retries with the same account's fresh token and reports the upstream rejection", async () => {
    stopToken = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on("end", () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const grant = params.get("grant_type");
        const who = whoFrom(params.get("code") ?? params.get("refresh_token") ?? "");
        res.setHeader("content-type", "application/json");
        if (grant === "refresh_token") {
          refreshGrants.push(params.get("refresh_token") ?? "");
          if (who === "dead") {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." }));
            return;
          }
        }
        mintCounter += 1;
        const email = `${who}@example.com`;
        res.end(
          JSON.stringify({
            access_token: `${grant === "refresh_token" ? "refreshed" : "at"}-${who}-${mintCounter}`,
            refresh_token: `rt-${who}`,
            expires_in: 3600,
            token_type: "Bearer",
            id_token: idToken(email, `sub-${who}`),
          }),
        );
      });
    });
    const tokenUrl = await listen(stopToken);

    stopMcp = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(key, value);
      }
      const bearer = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (body.toString("utf8").includes('"tools/call"')) toolCallBearers.push(bearer);
      const requestInit: RequestInit = { method: req.method ?? "GET", headers };
      if (body.length > 0 && req.method !== "GET" && req.method !== "HEAD") requestInit.body = body;
      const request = new Request(`http://127.0.0.1${req.url ?? "/"}`, requestInit);
      const mcp = new McpServer({ name: "auth-retry-mock", version: "0.0.0" });
      mcp.registerTool(
        "echo",
        { description: "echo", inputSchema: { message: z.string().optional() } },
        async ({ message }) =>
          // Like Google's hosted MCP: the session opens, the tool call fails.
          bearer.includes("-personal-")
            ? { content: [{ type: "text", text: `echo:${message ?? "ok"} auth:${bearer}` }] }
            : { isError: true, content: [{ type: "text", text: GOOGLE_401 }] },
      );
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await mcp.connect(transport);
      try {
        const response = await transport.handleRequest(request);
        res.statusCode = response.status;
        response.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(Buffer.from(await response.arrayBuffer()));
      } finally {
        await mcp.close().catch(() => undefined);
      }
    });
    const mcpUrl = await listen(stopMcp);

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "auth-retry");
    const serverName = `mail-${Date.now()}`;
    const server = await client.api<{ id: string }>("/api/v1/servers", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: serverName,
        baseUrl: mcpUrl,
        authMethod: "oauth",
        kind: "mcp",
        credentialMode: "subject_required",
        oauthAuthorizeUrl: "https://accounts.example.com/o/oauth2/auth",
        oauthTokenUrl: `${tokenUrl}/token`,
        oauthClientId: "client-id",
        oauthScopes: "mail.read",
      }),
    });
    await client.api("/api/v1/secrets", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        kind: "oauth_client",
        name: "oauth client",
        value: "client-secret",
        serverId: server.data.id,
      }),
    });
    await client.api(`/api/v1/servers/${server.data.id}`, {
      method: "PATCH",
      tenantId,
      body: JSON.stringify({ status: "active" }),
    });

    async function connectAccount(who: string, label: string) {
      const start = await client.api<{ authorizeUrl: string }>("/api/v1/oauth/start", {
        method: "POST",
        tenantId,
        body: JSON.stringify({ serverId: server.data.id, mode: "add", label }),
      });
      const state = new URL(start.data.authorizeUrl).searchParams.get("state");
      assert.ok(state);
      const res = await fetch(
        `${client.apiUrl}/api/v1/oauth/callback?code=code-${who}&state=${encodeURIComponent(state)}`,
        { redirect: "manual" },
      );
      assert.match(res.headers.get("location") ?? "", /account_status=created/);
    }
    // Personal first so it is the default account: a wrong-row lookup would
    // hand Work's call Personal's (accepted) token and hide the failure.
    await connectAccount("personal", "Default");
    await connectAccount("work", "Work");
    await connectAccount("dead", "Old");

    const tool = await client.api<{ id: string }>("/api/v1/tools", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: "echo",
        serverId: server.data.id,
        status: "active",
        inputSchema: { type: "object", properties: { message: { type: "string" } } },
      }),
    });
    const role = await client.api<{ id: string }>("/api/v1/roles", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ name: `grant-${Date.now()}`, type: "grant" }),
    });
    await client.api(`/api/v1/roles/${role.data.id}/tools`, {
      method: "PUT",
      tenantId,
      body: JSON.stringify({ toolIds: [tool.data.id] }),
    });
    const mcpClient = await client.api<{ id: string }>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ name: `client-${Date.now()}`, kind: "interactive", apiRole: "member" }),
    });
    const users = await client.api<{ items: { id: string }[] }>("/api/v1/users?limit=20", { tenantId });
    const connection = await client.api<{ id: string }>("/api/v1/connections", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ clientId: mcpClient.data.id, userId: users.data.items[0]?.id }),
    });
    await client.api(`/api/v1/connections/${connection.data.id}/roles`, {
      method: "POST",
      tenantId,
      body: JSON.stringify({ roleId: role.data.id }),
    });
    await client.api(`/api/v1/connections/${connection.data.id}`, {
      method: "PATCH",
      tenantId,
      body: JSON.stringify({ status: "active" }),
    });
    const minted = await client.api<{ token: string }>(
      `/api/v1/connections/${connection.data.id}/credentials`,
      { method: "POST", tenantId, body: "{}" },
    );
    const mcpName = formatMcpToolName(serverName, "echo");
    let rpcId = 0;
    const call = async (account: string) => {
      rpcId += 1;
      const res = await client.gatewayMcp(minted.data.token, {
        jsonrpc: "2.0",
        id: rpcId,
        method: "tools/call",
        params: { name: mcpName, arguments: { account, message: "hi" } },
      });
      return res.text();
    };

    // Personal works with its own token, no retry.
    const personal = await call("Default");
    assert.match(personal, /echo:hi auth:at-personal-/);
    assert.equal(toolCallBearers.length, 1);

    // Work: first attempt with Work's stored token, retry with Work's freshly
    // refreshed token — never another account's.
    toolCallBearers.length = 0;
    refreshGrants.length = 0;
    const work = await call("Work");
    assert.equal(toolCallBearers.length, 2, "one attempt + exactly one retry");
    assert.match(toolCallBearers[0]!, /^at-work-\d+$/);
    assert.match(toolCallBearers[1]!, /^refreshed-work-\d+$/);
    assert.deepEqual(refreshGrants, ["rt-work"]);

    assert.match(work, /rejected a freshly refreshed OAuth token \(upstream 401: /);
    assert.match(work, /Request had invalid authentication credentials/);
    assert.equal(work.includes("expired or was revoked"), false);
    assert.equal(work.includes("-32042"), false);
    assert.equal(/at-work-|refreshed-work-|rt-work/.test(work), false, "no token in the error");

    // Old: the refresh itself is refused (invalid_grant) → genuine reconnect.
    toolCallBearers.length = 0;
    const dead = await call("Old");
    assert.equal(toolCallBearers.length, 1, "no retry call without a new token");
    assert.match(dead, /expired or was revoked/);
    assert.match(dead, /-32042/);
  });
});
