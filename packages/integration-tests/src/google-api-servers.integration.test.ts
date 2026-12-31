import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, describe, it } from "node:test";
import { formatMcpToolName, getConnectorPreset } from "@jackline/shared";
import { createApiClient } from "./helpers/fixtures.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

function idToken(email: string, sub: string): string {
  const payload = Buffer.from(JSON.stringify({ email, sub })).toString(
    "base64url",
  );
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

describe("Google API servers", () => {
  const stops: Array<() => Promise<void>> = [];

  after(async () => {
    for (const stop of stops) await stop();
  });

  it("seeds Gmail API tools without changing the Gmail MCP server", async () => {
    const gmailApi = getConnectorPreset("gmail_api");
    const gmailMcp = getConnectorPreset("gmail");
    assert.ok(gmailApi);
    assert.ok(gmailMcp);

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "gmail-api-seed");

    const mcp = await client.api<{ id: string; connectorKey: string | null }>(
      "/api/v1/servers",
      {
        method: "POST",
        tenantId,
        body: JSON.stringify({
          name: gmailMcp.name,
          baseUrl: gmailMcp.baseUrl,
          authMethod: gmailMcp.authMethod,
          kind: gmailMcp.kind,
          credentialMode: gmailMcp.credentialMode,
          source: "catalog",
          connectorKey: gmailMcp.key,
          oauthAuthorizeUrl: gmailMcp.oauthAuthorizeUrl,
          oauthTokenUrl: gmailMcp.oauthTokenUrl,
          oauthScopes: gmailMcp.oauthScopes,
        }),
      },
    );

    const api = await client.api<{ id: string }>("/api/v1/servers", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: gmailApi.name,
        baseUrl: gmailApi.baseUrl,
        authMethod: gmailApi.authMethod,
        kind: gmailApi.kind,
        credentialMode: gmailApi.credentialMode,
        source: "catalog",
        connectorKey: gmailApi.key,
        oauthAuthorizeUrl: gmailApi.oauthAuthorizeUrl,
        oauthTokenUrl: gmailApi.oauthTokenUrl,
        oauthScopes: gmailApi.oauthScopes,
      }),
    });

    const apiTools = await client.api<{
      items: Array<{ name: string; serverId: string }>;
    }>(`/api/v1/tools?serverId=${api.data.id}&limit=50`, { tenantId });
    const names = apiTools.data.items.map((tool) => tool.name).sort();
    assert.ok(names.includes("gmail_api_archive_threads"));
    assert.ok(names.includes("gmail_api_search_threads"));
    assert.equal(
      names.some((name) => name === "unlabel_thread" || name === "search_threads"),
      false,
    );

    const mcpTools = await client.api<{ items: Array<{ name: string }> }>(
      `/api/v1/tools?serverId=${mcp.data.id}&limit=50`,
      { tenantId },
    );
    assert.equal(mcpTools.data.items.length, 0);

    const listed = await client.api<{
      items: Array<{ id: string; connectorKey: string | null }>;
    }>("/api/v1/servers?limit=50", { tenantId });
    assert.ok(listed.data.items.some((row) => row.id === mcp.data.id));
    assert.ok(listed.data.items.some((row) => row.id === api.data.id));
  });

  it("archives via Gmail API with per-account tokens and INBOX-only modify", async () => {
    const modifyBodies: unknown[] = [];
    const seenAuth: string[] = [];

    const google = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on("end", () => {
        const auth = req.headers.authorization ?? "";
        seenAuth.push(auth);
        const url = req.url ?? "";
        if (req.method === "POST" && url.includes("/modify")) {
          modifyBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ id: "t1" }));
          return;
        }
        res.statusCode = 404;
        res.end("missing");
      });
    });
    const googleUrl = await listen(google);
    stops.push(
      () =>
        new Promise((resolve) => {
          google.close(() => resolve());
        }),
    );

    const tokenServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on("end", () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const code = params.get("code") ?? "";
        const refresh = params.get("refresh_token") ?? "";
        const email =
          refresh.includes("other") || code === "code-other"
            ? "other@example.com"
            : "me@example.com";
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            access_token: `at-${email}`,
            refresh_token: `rt-${email}`,
            expires_in: 3600,
            token_type: "Bearer",
            id_token: idToken(email, `sub-${email}`),
          }),
        );
      });
    });
    const tokenUrl = await listen(tokenServer);
    stops.push(
      () =>
        new Promise((resolve) => {
          tokenServer.close(() => resolve());
        }),
    );

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "gmail-api-call");
    const serverName = `Gmail API ${Date.now()}`;
    const server = await client.api<{ id: string }>("/api/v1/servers", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: serverName,
        baseUrl: googleUrl,
        authMethod: "oauth",
        kind: "api",
        credentialMode: "subject_required",
        source: "catalog",
        connectorKey: "gmail_api",
        oauthAuthorizeUrl: "https://accounts.example.com/o/oauth2/auth",
        oauthTokenUrl: `${tokenUrl}/token`,
        oauthClientId: "client-id",
        oauthScopes: "https://www.googleapis.com/auth/gmail.modify",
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

    const tools = await client.api<{
      items: Array<{ id: string; name: string }>;
    }>(`/api/v1/tools?serverId=${server.data.id}&limit=50`, { tenantId });
    const archive = tools.data.items.find(
      (tool) => tool.name === "gmail_api_archive_threads",
    );
    assert.ok(archive);
    await client.api(`/api/v1/tools/${archive.id}`, {
      method: "PATCH",
      tenantId,
      body: JSON.stringify({ status: "active" }),
    });

    async function callback(code: string, startBody: Record<string, unknown>) {
      const start = await client.api<{ authorizeUrl: string }>(
        "/api/v1/oauth/start",
        {
          method: "POST",
          tenantId,
          body: JSON.stringify({ serverId: server.data.id, ...startBody }),
        },
      );
      const state = new URL(start.data.authorizeUrl).searchParams.get("state");
      assert.ok(state);
      const res = await fetch(
        `${client.apiUrl}/api/v1/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
        { redirect: "manual" },
      );
      return res.headers.get("location") ?? "";
    }

    const first = await callback("code-me", {
      mode: "add",
      label: "Work",
      expectedEmail: "me@example.com",
    });
    assert.match(first, /account_status=created/);
    const second = await callback("code-other", {
      mode: "add",
      label: "Personal",
    });
    assert.match(second, /account_status=created/);

    const role = await client.api<{ id: string }>("/api/v1/roles", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ name: `grant-${Date.now()}`, type: "grant" }),
    });
    await client.api(`/api/v1/roles/${role.data.id}/tools`, {
      method: "PUT",
      tenantId,
      body: JSON.stringify({ toolIds: [archive.id] }),
    });
    const mcpClient = await client.api<{ id: string }>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: `client-${Date.now()}`,
        kind: "interactive",
        apiRole: "member",
      }),
    });
    const users = await client.api<{ items: { id: string }[] }>(
      "/api/v1/users?limit=20",
      { tenantId },
    );
    const connection = await client.api<{ id: string }>("/api/v1/connections", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        clientId: mcpClient.data.id,
        userId: users.data.items[0]?.id,
      }),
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

    const mcpName = formatMcpToolName(serverName, "gmail_api_archive_threads");
    const unnamed = await client.gatewayMcp(minted.data.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: mcpName, arguments: { threadIds: ["t1"] } },
    });
    const unnamedText = await unnamed.text();
    assert.match(unnamedText, /2 connected accounts/);

    const named = await client.gatewayMcp(minted.data.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: mcpName,
        arguments: { account: "Work", threadIds: ["t1"] },
      },
    });
    const namedText = await named.text();
    assert.match(namedText, /Using account Work/);
    assert.match(namedText, /\\"ok\\": true/);
    assert.deepEqual(modifyBodies, [{ removeLabelIds: ["INBOX"] }]);
    assert.ok(seenAuth.some((value) => value.includes("at-me@example.com")));
    assert.equal(
      seenAuth.some((value) => value.includes("at-other@example.com")),
      false,
    );
  });

  it("seeds Drive API tools without changing the Drive MCP server", async () => {
    const driveApi = getConnectorPreset("google_drive_api");
    const driveMcp = getConnectorPreset("google_drive");
    assert.ok(driveApi);
    assert.ok(driveMcp);

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "drive-api-seed");

    const mcp = await client.api<{ id: string; connectorKey: string | null }>(
      "/api/v1/servers",
      {
        method: "POST",
        tenantId,
        body: JSON.stringify({
          name: driveMcp.name,
          baseUrl: driveMcp.baseUrl,
          authMethod: driveMcp.authMethod,
          kind: driveMcp.kind,
          credentialMode: driveMcp.credentialMode,
          source: "catalog",
          connectorKey: driveMcp.key,
          oauthAuthorizeUrl: driveMcp.oauthAuthorizeUrl,
          oauthTokenUrl: driveMcp.oauthTokenUrl,
          oauthScopes: driveMcp.oauthScopes,
        }),
      },
    );

    const api = await client.api<{ id: string }>("/api/v1/servers", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: driveApi.name,
        baseUrl: driveApi.baseUrl,
        authMethod: driveApi.authMethod,
        kind: driveApi.kind,
        credentialMode: driveApi.credentialMode,
        source: "catalog",
        connectorKey: driveApi.key,
        oauthAuthorizeUrl: driveApi.oauthAuthorizeUrl,
        oauthTokenUrl: driveApi.oauthTokenUrl,
        oauthScopes: driveApi.oauthScopes,
      }),
    });

    const apiTools = await client.api<{
      items: Array<{ name: string; serverId: string }>;
    }>(`/api/v1/tools?serverId=${api.data.id}&limit=50`, { tenantId });
    const names = apiTools.data.items.map((tool) => tool.name).sort();
    assert.ok(names.includes("drive_api_search_files"));
    assert.ok(names.includes("drive_api_read_file"));
    assert.equal(
      names.some((name) => /delete|trash|permission|share/i.test(name)),
      false,
    );

    const mcpTools = await client.api<{ items: Array<{ name: string }> }>(
      `/api/v1/tools?serverId=${mcp.data.id}&limit=50`,
      { tenantId },
    );
    assert.equal(mcpTools.data.items.length, 0);

    const listed = await client.api<{
      items: Array<{ id: string; connectorKey: string | null; oauthScopes: string | null }>;
    }>("/api/v1/servers?limit=50", { tenantId });
    const mcpRow = listed.data.items.find((row) => row.id === mcp.data.id);
    const apiRow = listed.data.items.find((row) => row.id === api.data.id);
    assert.ok(mcpRow);
    assert.ok(apiRow);
    assert.equal(mcpRow?.connectorKey, "google_drive");
    assert.equal(apiRow?.connectorKey, "google_drive_api");
  });

  it("searches Drive API with per-account tokens", async () => {
    const seenAuth: string[] = [];
    const seenUrls: string[] = [];

    const google = createServer((req, res) => {
      seenAuth.push(req.headers.authorization ?? "");
      seenUrls.push(req.url ?? "");
      if (req.method === "GET" && (req.url ?? "").includes("/files")) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ files: [{ id: "f1", name: "Notes" }] }));
        return;
      }
      res.statusCode = 404;
      res.end("missing");
    });
    const googleUrl = await listen(google);
    stops.push(
      () =>
        new Promise((resolve) => {
          google.close(() => resolve());
        }),
    );

    const tokenServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on("end", () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const code = params.get("code") ?? "";
        const refresh = params.get("refresh_token") ?? "";
        const email =
          refresh.includes("other") || code === "code-other"
            ? "other@example.com"
            : "me@example.com";
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            access_token: `at-${email}`,
            refresh_token: `rt-${email}`,
            expires_in: 3600,
            token_type: "Bearer",
            id_token: idToken(email, `sub-${email}`),
          }),
        );
      });
    });
    const tokenUrl = await listen(tokenServer);
    stops.push(
      () =>
        new Promise((resolve) => {
          tokenServer.close(() => resolve());
        }),
    );

    const client = await createApiClient();
    const { tenantId } = await createAuthenticatedAdmin(client, "drive-api-call");
    const serverName = `Drive API ${Date.now()}`;
    const server = await client.api<{ id: string }>("/api/v1/servers", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: serverName,
        baseUrl: googleUrl,
        authMethod: "oauth",
        kind: "api",
        credentialMode: "subject_required",
        source: "catalog",
        connectorKey: "google_drive_api",
        oauthAuthorizeUrl: "https://accounts.example.com/o/oauth2/auth",
        oauthTokenUrl: `${tokenUrl}/token`,
        oauthClientId: "client-id",
        oauthScopes: "https://www.googleapis.com/auth/drive",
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

    const tools = await client.api<{
      items: Array<{ id: string; name: string }>;
    }>(`/api/v1/tools?serverId=${server.data.id}&limit=50`, { tenantId });
    const search = tools.data.items.find(
      (tool) => tool.name === "drive_api_search_files",
    );
    assert.ok(search);
    await client.api(`/api/v1/tools/${search.id}`, {
      method: "PATCH",
      tenantId,
      body: JSON.stringify({ status: "active" }),
    });

    async function callback(code: string, startBody: Record<string, unknown>) {
      const start = await client.api<{ authorizeUrl: string }>(
        "/api/v1/oauth/start",
        {
          method: "POST",
          tenantId,
          body: JSON.stringify({ serverId: server.data.id, ...startBody }),
        },
      );
      const state = new URL(start.data.authorizeUrl).searchParams.get("state");
      assert.ok(state);
      const res = await fetch(
        `${client.apiUrl}/api/v1/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
        { redirect: "manual" },
      );
      return res.headers.get("location") ?? "";
    }

    const first = await callback("code-me", {
      mode: "add",
      label: "Work",
      expectedEmail: "me@example.com",
    });
    assert.match(first, /account_status=created/);
    const second = await callback("code-other", {
      mode: "add",
      label: "Personal",
    });
    assert.match(second, /account_status=created/);

    const role = await client.api<{ id: string }>("/api/v1/roles", {
      method: "POST",
      tenantId,
      body: JSON.stringify({ name: `grant-${Date.now()}`, type: "grant" }),
    });
    await client.api(`/api/v1/roles/${role.data.id}/tools`, {
      method: "PUT",
      tenantId,
      body: JSON.stringify({ toolIds: [search.id] }),
    });
    const mcpClient = await client.api<{ id: string }>("/api/v1/clients", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        name: `client-${Date.now()}`,
        kind: "interactive",
        apiRole: "member",
      }),
    });
    const users = await client.api<{ items: { id: string }[] }>(
      "/api/v1/users?limit=20",
      { tenantId },
    );
    const connection = await client.api<{ id: string }>("/api/v1/connections", {
      method: "POST",
      tenantId,
      body: JSON.stringify({
        clientId: mcpClient.data.id,
        userId: users.data.items[0]?.id,
      }),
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

    const mcpName = formatMcpToolName(serverName, "drive_api_search_files");
    const unnamed = await client.gatewayMcp(minted.data.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: mcpName, arguments: { q: "name contains 'Notes'" } },
    });
    const unnamedText = await unnamed.text();
    assert.match(unnamedText, /2 connected accounts/);

    const named = await client.gatewayMcp(minted.data.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: mcpName,
        arguments: { account: "Work", q: "name contains 'Notes'" },
      },
    });
    const namedText = await named.text();
    assert.match(namedText, /Using account Work/);
    assert.match(namedText, /Notes/);
    assert.ok(seenAuth.some((value) => value.includes("at-me@example.com")));
    assert.equal(
      seenAuth.some((value) => value.includes("at-other@example.com")),
      false,
    );
    assert.ok(seenUrls.some((url) => url.includes("/files")));
  });
});
