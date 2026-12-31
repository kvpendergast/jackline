import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ok, err } from "neverthrow";
import pino from "pino";
import { JacklineError } from "@jackline/shared";
import type { GatewayConnectionContext } from "../auth/types.js";
import type { UpstreamServerRow } from "../mcp/upstreamClient.js";
import { proxyGoogleApiToolCall } from "./proxyGoogleApiToolCall.js";
import type { GoogleFetch } from "./googleHttp.js";

const log = pino({ enabled: false });

const gw = {
  tenantId: "tenant-1",
  connection: { userId: "user-1" },
  log,
} as unknown as GatewayConnectionContext;

const server: UpstreamServerRow = {
  id: "server-api",
  name: "Gmail API",
  baseUrl: "https://gmail.googleapis.com",
  authMethod: "oauth",
  credentialMode: "subject_required",
  kind: "api",
  status: "active",
  connectorKey: "gmail_api",
};

describe("proxyGoogleApiToolCall", () => {
  it("passes the selected accountId into token resolution", async () => {
    const seen: Array<string | undefined> = [];
    const fetchImpl: GoogleFetch = async () =>
      new Response(JSON.stringify({ labels: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const result = await proxyGoogleApiToolCall(
      gw,
      server,
      {
        toolId: "tool-1",
        toolName: "gmail_api_list_labels",
        connectorKey: "gmail_api",
      },
      {},
      { accountId: "acct-work" },
      {
        fetchImpl,
        resolveAuthHeaders: async (_log, _tenant, _user, _server, options) => {
          seen.push(options?.accountId);
          return ok({ Authorization: "Bearer work-token" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.deepEqual(seen, ["acct-work"]);
  });

  it("force-refreshes after a 401 and retries with the new token", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "Bearer stale") {
        return new Response(
          JSON.stringify({
            error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ labels: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      server,
      {
        toolId: "tool-1",
        toolName: "gmail_api_list_labels",
        connectorKey: "gmail_api",
      },
      {},
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
  });

  it("force-refreshes and retries the whole archive batch after a 401", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "Bearer stale") {
        return new Response(
          JSON.stringify({
            error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ id: "t1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      server,
      {
        toolId: "tool-1",
        toolName: "gmail_api_archive_threads",
        connectorKey: "gmail_api",
      },
      { threadIds: ["t1", "t2"] },
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, [
      "Bearer stale",
      "Bearer fresh",
      "Bearer fresh",
    ]);
    if (result.isOk()) {
      const text = result.value.content[0];
      assert.equal(text?.type, "text");
      if (text?.type === "text") {
        assert.match(text.text, /"ok": true/);
      }
    }
  });

  it("returns an expiry error when archive refresh fails", async () => {
    const fetchImpl: GoogleFetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: 401, message: "Invalid Credentials" },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );

    const result = await proxyGoogleApiToolCall(
      gw,
      server,
      {
        toolId: "tool-1",
        toolName: "gmail_api_archive_threads",
        connectorKey: "gmail_api",
      },
      { threadIds: ["t1"] },
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            return err(
              new JacklineError(
                "INTERNAL",
                "Gmail API upstream access expired or was revoked.",
              ),
            );
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isErr(), true);
    if (result.isErr()) {
      assert.match(result.error.message, /expired or was revoked/i);
    }
  });

  it("returns an expiry error when refresh fails", async () => {
    const fetchImpl: GoogleFetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: 401, message: "Invalid Credentials" },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );

    const result = await proxyGoogleApiToolCall(
      gw,
      server,
      {
        toolId: "tool-1",
        toolName: "gmail_api_list_labels",
        connectorKey: "gmail_api",
      },
      {},
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            return err(
              new JacklineError(
                "INTERNAL",
                "Gmail API upstream access expired or was revoked.",
              ),
            );
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isErr(), true);
    if (result.isErr()) {
      assert.match(result.error.message, /expired or was revoked/i);
    }
  });

  it("force-refreshes a Drive API 401 and retries with the new token", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "Bearer stale") {
        return new Response(
          JSON.stringify({
            error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const driveServer: UpstreamServerRow = {
      ...server,
      id: "server-drive",
      name: "Google Drive API",
      baseUrl: "https://www.googleapis.com/drive/v3",
      connectorKey: "google_drive_api",
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      driveServer,
      {
        toolId: "tool-drive",
        toolName: "drive_api_search_files",
        connectorKey: "google_drive_api",
      },
      { q: "trashed = false" },
      { accountId: "acct-work" },
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
  });

  it("force-refreshes a Calendar API 401 and retries with the new token", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "Bearer stale") {
        return new Response(
          JSON.stringify({
            error: { code: 401, message: "Invalid Credentials" },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const calendarServer: UpstreamServerRow = {
      ...server,
      id: "server-cal",
      name: "Google Calendar API",
      baseUrl: "https://www.googleapis.com/calendar/v3",
      connectorKey: "google_calendar_api",
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      calendarServer,
      {
        toolId: "tool-cal",
        toolName: "calendar_api_list_calendars",
        connectorKey: "google_calendar_api",
      },
      {},
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
  });

  const driveServer: UpstreamServerRow = {
    ...server,
    id: "server-drive",
    name: "Google Drive API",
    baseUrl: "https://www.googleapis.com/drive/v3",
    connectorKey: "google_drive_api",
  };

  function unauthorized(): Response {
    return new Response(
      JSON.stringify({
        error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" },
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
  }

  it("force-refreshes after a 401 on the read_file download", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      const download = url.searchParams.get("alt") === "media";
      if (auth === "Bearer stale" && download) return unauthorized();
      if (download) {
        return new Response("hello", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response(
        JSON.stringify({
          id: "f1",
          name: "Notes",
          mimeType: "text/plain",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      driveServer,
      {
        toolId: "tool-drive",
        toolName: "drive_api_read_file",
        connectorKey: "google_drive_api",
      },
      { fileId: "f1" },
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, [
      "Bearer stale",
      "Bearer stale",
      "Bearer fresh",
      "Bearer fresh",
    ]);
  });

  it("force-refreshes after a 401 on move_file metadata", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "Bearer stale") return unauthorized();
      return new Response(
        JSON.stringify({
          id: "f1",
          name: "Notes",
          mimeType: "text/plain",
          parents: ["folder2"],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      driveServer,
      {
        toolId: "tool-drive",
        toolName: "drive_api_move_file",
        connectorKey: "google_drive_api",
      },
      { fileId: "f1", parentId: "folder2" },
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
  });

  it("force-refreshes after a 401 on the move_file parent update", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      const method = String(init.method ?? "GET");
      if (auth === "Bearer stale" && method === "PATCH") return unauthorized();
      return new Response(
        JSON.stringify({
          id: "f1",
          name: "Notes",
          mimeType: "text/plain",
          parents: method === "PATCH" ? ["folder2"] : ["folder1"],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      driveServer,
      {
        toolId: "tool-drive",
        toolName: "drive_api_move_file",
        connectorKey: "google_drive_api",
      },
      { fileId: "f1", parentId: "folder2" },
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, [
      "Bearer stale",
      "Bearer stale",
      "Bearer fresh",
      "Bearer fresh",
    ]);
  });

  it("force-refreshes after a 401 on update_file_content", async () => {
    const tokens: string[] = [];
    let refreshCalls = 0;
    const fetchImpl: GoogleFetch = async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "Bearer stale") return unauthorized();
      return new Response(
        JSON.stringify({ id: "f1", name: "Notes", mimeType: "text/plain" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await proxyGoogleApiToolCall(
      gw,
      driveServer,
      {
        toolId: "tool-drive",
        toolName: "drive_api_update_file_content",
        connectorKey: "google_drive_api",
      },
      { fileId: "f1", content: "updated" },
      undefined,
      {
        fetchImpl,
        resolveAuthHeaders: async (_l, _t, _u, _s, options) => {
          if (options?.forceRefresh) {
            refreshCalls += 1;
            return ok({ Authorization: "Bearer fresh" });
          }
          return ok({ Authorization: "Bearer stale" });
        },
      },
    );
    assert.equal(result.isOk(), true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
  });
});
