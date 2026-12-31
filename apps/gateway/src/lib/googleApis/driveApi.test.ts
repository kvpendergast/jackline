import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pino from "pino";
import {
  driveExportMimeType,
  executeDriveApiTool,
} from "./driveApi.js";
import type { GoogleFetch } from "./googleHttp.js";

const log = pino({ enabled: false });

type Recorded = {
  method: string;
  url: string;
  body: string | null;
  authorization: string | null;
  contentType: string | null;
};

function mockFetch(
  handler: (req: Recorded) => {
    status: number;
    body: string;
    contentType?: string;
  },
): { fetchImpl: GoogleFetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: GoogleFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    const recorded: Recorded = {
      method: String(init.method ?? "GET"),
      url: url.toString(),
      body: typeof init.body === "string" ? init.body : null,
      authorization: headers.get("authorization"),
      contentType: headers.get("content-type"),
    };
    calls.push(recorded);
    const result = handler(recorded);
    return new Response(result.body, {
      status: result.status,
      headers: {
        "content-type": result.contentType ?? "application/json",
      },
    });
  };
  return { fetchImpl, calls };
}

function jsonOk(value: unknown): { status: number; body: string } {
  return { status: 200, body: JSON.stringify(value) };
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  assert.equal(first?.type, "text");
  return first?.text ?? "";
}

function ctx(fetchImpl: GoogleFetch, token = "token-work") {
  return {
    log,
    serverId: "server-1",
    toolId: "tool-1",
    baseUrl: "https://www.googleapis.com/drive/v3",
    headers: { Authorization: `Bearer ${token}` },
    fetchImpl,
  };
}

describe("Google Drive API tools", () => {
  it("maps Google native types to export MIME types", () => {
    assert.equal(
      driveExportMimeType("application/vnd.google-apps.document"),
      "text/plain",
    );
    assert.equal(
      driveExportMimeType("application/vnd.google-apps.spreadsheet"),
      "text/csv",
    );
    assert.equal(
      driveExportMimeType("application/vnd.google-apps.presentation"),
      "text/plain",
    );
    assert.equal(driveExportMimeType("application/pdf"), null);
  });

  it("searches with q, paging, limited fields, and shared-drive flags", async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonOk({ files: [{ id: "f1", name: "Notes" }], nextPageToken: "n2" }),
    );
    const result = await executeDriveApiTool(
      "drive_api_search_files",
      { q: "name contains 'Notes'", pageSize: 5, pageToken: "n1" },
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    const url = new URL(calls[0]!.url);
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(url.pathname, "/drive/v3/files");
    assert.equal(url.searchParams.get("q"), "name contains 'Notes'");
    assert.equal(url.searchParams.get("pageSize"), "5");
    assert.equal(url.searchParams.get("pageToken"), "n1");
    assert.equal(url.searchParams.get("supportsAllDrives"), "true");
    assert.equal(url.searchParams.get("includeItemsFromAllDrives"), "true");
    assert.match(url.searchParams.get("fields") ?? "", /files\(id,name,mimeType/);
  });

  it("exports Docs as text and caps the returned content", async () => {
    const { fetchImpl, calls } = mockFetch((req) => {
      if (req.url.includes("/export")) {
        return {
          status: 200,
          body: "abcdefghij",
          contentType: "text/plain",
        };
      }
      return jsonOk({
        id: "doc1",
        name: "Spec",
        mimeType: "application/vnd.google-apps.document",
      });
    });
    const result = await executeDriveApiTool(
      "drive_api_read_file",
      { fileId: "doc1", maxChars: 4 },
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    assert.equal(calls.length, 2);
    const exportUrl = new URL(calls[1]!.url);
    assert.equal(exportUrl.pathname, "/drive/v3/files/doc1/export");
    assert.equal(exportUrl.searchParams.get("mimeType"), "text/plain");
    if (result.isOk()) {
      const parsed = JSON.parse(textOf(result.value)) as {
        content: string;
        truncated: boolean;
        exportMimeType: string;
      };
      assert.equal(parsed.content, "abcd");
      assert.equal(parsed.truncated, true);
      assert.equal(parsed.exportMimeType, "text/plain");
    }
  });

  it("exports Sheets as csv and refuses binary files", async () => {
    const sheet = mockFetch((req) => {
      if (req.url.includes("/export")) {
        return { status: 200, body: "a,b\n1,2\n", contentType: "text/csv" };
      }
      return jsonOk({
        id: "sheet1",
        name: "Grid",
        mimeType: "application/vnd.google-apps.spreadsheet",
      });
    });
    const sheetResult = await executeDriveApiTool(
      "drive_api_read_file",
      { fileId: "sheet1" },
      ctx(sheet.fetchImpl),
    );
    assert.equal(sheetResult.isOk(), true);
    assert.equal(
      new URL(sheet.calls[1]!.url).searchParams.get("mimeType"),
      "text/csv",
    );

    const binary = mockFetch(() =>
      jsonOk({
        id: "bin1",
        name: "photo.png",
        mimeType: "image/png",
      }),
    );
    const refused = await executeDriveApiTool(
      "drive_api_read_file",
      { fileId: "bin1" },
      ctx(binary.fetchImpl),
    );
    assert.equal(refused.isErr(), true);
    if (refused.isErr()) {
      assert.match(refused.error.message, /binary/i);
    }
    assert.equal(binary.calls.length, 1);
  });

  it("rejects invalid ids and never calls delete or sharing paths", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonOk({ id: "f1" }));
    const bad = await executeDriveApiTool(
      "drive_api_get_file",
      { fileId: "../etc/passwd" },
      ctx(fetchImpl),
    );
    assert.equal(bad.isErr(), true);
    assert.equal(calls.length, 0);

    const unknown = await executeDriveApiTool(
      "drive_api_delete_file",
      { fileId: "f1" },
      ctx(fetchImpl),
    );
    assert.equal(unknown.isErr(), true);
    assert.equal(calls.length, 0);

    const created = await executeDriveApiTool(
      "drive_api_create_folder",
      { name: "Inbox", parentId: "root" },
      ctx(fetchImpl),
    );
    assert.equal(created.isOk(), true);
    for (const call of calls) {
      assert.equal(call.url.includes("/permissions"), false);
      assert.equal(call.method === "DELETE", false);
      assert.equal(call.url.includes("trashed=true"), false);
    }
  });

  it("creates a Google Doc through the upload URI on the same origin", async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonOk({ id: "doc2", name: "Draft" }),
    );
    const result = await executeDriveApiTool(
      "drive_api_create_file",
      {
        name: "Draft",
        content: "hello",
        parentId: "folder1",
        convertToGoogleDoc: true,
      },
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    const url = new URL(calls[0]!.url);
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(url.pathname, "/upload/drive/v3/files");
    assert.equal(url.searchParams.get("uploadType"), "multipart");
    assert.match(calls[0]!.body ?? "", /application\/vnd.google-apps.document/);
    assert.match(calls[0]!.contentType ?? "", /multipart\/related/);
  });

  it("rejects mimeType values that are not on the write allowlist", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonOk({ id: "f1" }));
    const injected = await executeDriveApiTool(
      "drive_api_create_file",
      {
        name: "Notes",
        content: "hello",
        mimeType: "text/plain\r\nX-Injected: 1",
      },
      ctx(fetchImpl),
    );
    const param = await executeDriveApiTool(
      "drive_api_update_file_content",
      {
        fileId: "f1",
        content: "hello",
        mimeType: "text/plain; charset=utf-8",
      },
      ctx(fetchImpl),
    );
    const unknownText = await executeDriveApiTool(
      "drive_api_create_file",
      { name: "Notes", content: "hello", mimeType: "text/css" },
      ctx(fetchImpl),
    );
    assert.equal(injected.isErr(), true);
    assert.equal(param.isErr(), true);
    assert.equal(unknownText.isErr(), true);
    assert.equal(calls.length, 0);
  });

  it("refuses to move a file that has no parent folders", async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonOk({
        id: "f1",
        name: "Orphan",
        mimeType: "text/plain",
        parents: [],
      }),
    );
    const result = await executeDriveApiTool(
      "drive_api_move_file",
      { fileId: "f1", parentId: "folder2" },
      ctx(fetchImpl),
    );
    assert.equal(result.isErr(), true);
    if (result.isErr()) {
      assert.match(result.error.message, /no parent folders/i);
    }
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, "GET");
  });

  it("uses the Authorization header from the selected account", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonOk({ files: [] }));
    await executeDriveApiTool(
      "drive_api_list_folder",
      { folderId: "root" },
      ctx(fetchImpl, "token-personal"),
    );
    assert.equal(calls[0]?.authorization, "Bearer token-personal");
    assert.match(new URL(calls[0]!.url).searchParams.get("q") ?? "", /'root' in parents/);
  });
});
