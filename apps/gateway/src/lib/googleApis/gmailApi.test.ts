import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pino from "pino";
import { executeGmailApiTool, GMAIL_ARCHIVE_REMOVE_LABEL_IDS } from "./gmailApi.js";
import type { GoogleFetch } from "./googleHttp.js";

const log = pino({ enabled: false });

type Recorded = {
  method: string;
  url: string;
  body: unknown;
  authorization: string | null;
};

function mockFetch(
  handler: (req: Recorded) => { status: number; json: unknown },
): { fetchImpl: GoogleFetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: GoogleFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    const recorded: Recorded = {
      method: String(init.method ?? "GET"),
      url: url.toString(),
      body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      authorization: headers.get("authorization"),
    };
    calls.push(recorded);
    const result = handler(recorded);
    return new Response(JSON.stringify(result.json), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, calls };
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
    baseUrl: "https://gmail.googleapis.com",
    headers: { Authorization: `Bearer ${token}` },
    fetchImpl,
  };
}

describe("Gmail API tools", () => {
  it("searches threads with q and paging", async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      status: 200,
      json: {
        threads: [{ id: "t1", snippet: "hi" }],
        nextPageToken: "n2",
        resultSizeEstimate: 1,
      },
    }));
    const result = await executeGmailApiTool(
      "gmail_api_search_threads",
      { q: "in:inbox", maxResults: 5, pageToken: "n1" },
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    assert.equal(calls.length, 1);
    const url = new URL(calls[0]!.url);
    assert.equal(url.pathname, "/gmail/v1/users/me/threads");
    assert.equal(url.searchParams.get("q"), "in:inbox");
    assert.equal(url.searchParams.get("maxResults"), "5");
    assert.equal(url.searchParams.get("pageToken"), "n1");
    if (result.isOk()) {
      assert.match(textOf(result.value), /"t1"/);
    }
  });

  it("returns metadata plus a decoded size-capped body", async () => {
    const { fetchImpl } = mockFetch(() => ({
      status: 200,
      json: {
        id: "m1",
        threadId: "t1",
        labelIds: ["INBOX"],
        snippet: "Hello",
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: "A <a@example.com>" },
            { name: "Subject", value: "Hi" },
          ],
          body: {
            data: Buffer.from("plain body text", "utf8").toString("base64url"),
          },
        },
      },
    }));
    const result = await executeGmailApiTool(
      "gmail_api_get_message",
      { messageId: "m1", maxBodyChars: 5 },
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    if (result.isOk()) {
      const parsed = JSON.parse(textOf(result.value)) as {
        bodyText: string;
        bodyTruncated: boolean;
        headers: { subject: string };
      };
      assert.equal(parsed.bodyText, "plain");
      assert.equal(parsed.bodyTruncated, true);
      assert.equal(parsed.headers.subject, "Hi");
    }
  });

  it("lists labels", async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      status: 200,
      json: { labels: [{ id: "INBOX", name: "INBOX" }] },
    }));
    const result = await executeGmailApiTool(
      "gmail_api_list_labels",
      {},
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    assert.equal(new URL(calls[0]!.url).pathname, "/gmail/v1/users/me/labels");
  });

  it("archives by removing only INBOX and returns per-thread results", async () => {
    const { fetchImpl, calls } = mockFetch((req) => {
      if (req.url.includes("/threads/bad/modify")) {
        return { status: 404, json: { error: { message: "not found" } } };
      }
      return { status: 200, json: { id: "ok" } };
    });
    const result = await executeGmailApiTool(
      "gmail_api_archive_threads",
      {
        threadIds: ["t1", "bad"],
        addLabelIds: ["TRASH"],
        removeLabelIds: ["UNREAD", "INBOX"],
      },
      ctx(fetchImpl),
    );
    assert.equal(result.isOk(), true);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.method, "POST");
      assert.deepEqual(call.body, {
        removeLabelIds: [...GMAIL_ARCHIVE_REMOVE_LABEL_IDS],
      });
      assert.equal(
        Object.prototype.hasOwnProperty.call(call.body as object, "addLabelIds"),
        false,
      );
    }
    if (result.isOk()) {
      const parsed = JSON.parse(textOf(result.value)) as {
        results: Array<{ threadId: string; ok: boolean }>;
      };
      assert.deepEqual(
        parsed.results.map((row) => [row.threadId, row.ok]),
        [
          ["t1", true],
          ["bad", false],
        ],
      );
    }
  });

  it("refuses TRASH on the general label tool", async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      status: 200,
      json: {},
    }));
    const result = await executeGmailApiTool(
      "gmail_api_modify_thread_labels",
      { threadIds: ["t1"], addLabelIds: ["TRASH"] },
      ctx(fetchImpl),
    );
    assert.equal(result.isErr(), true);
    assert.equal(calls.length, 0);
  });

  it("uses the Authorization header from the selected account", async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      status: 200,
      json: { labels: [] },
    }));
    await executeGmailApiTool(
      "gmail_api_list_labels",
      {},
      ctx(fetchImpl, "token-personal"),
    );
    assert.equal(calls[0]?.authorization, "Bearer token-personal");
  });
});
