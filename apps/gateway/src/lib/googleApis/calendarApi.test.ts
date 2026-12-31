import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pino from "pino";
import { executeCalendarApiTool } from "./calendarApi.js";
import type { GoogleFetch } from "./googleHttp.js";

const log = pino({ enabled: false });

function mockFetch(
  handler: (url: URL, method: string, body: unknown) => unknown,
): GoogleFetch {
  return async (url, init) => {
    const body =
      typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : null;
    const json = handler(url, String(init.method ?? "GET"), body);
    return new Response(JSON.stringify(json ?? {}), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

const ctxBase = {
  log,
  serverId: "server-1",
  toolId: "tool-1",
  baseUrl: "https://www.googleapis.com/calendar/v3",
  headers: { Authorization: "Bearer token-work" },
};

describe("Google Calendar API tools", () => {
  it("lists calendars under the calendar/v3 base path", async () => {
    let seen = "";
    const fetchImpl = mockFetch((url) => {
      seen = url.toString();
      return { items: [{ id: "primary" }] };
    });
    const result = await executeCalendarApiTool(
      "calendar_api_list_calendars",
      {},
      { ...ctxBase, fetchImpl },
    );
    assert.equal(result.isOk(), true);
    assert.match(seen, /\/calendar\/v3\/users\/me\/calendarList/);
  });

  it("searches events with q and time bounds", async () => {
    let seen: URL | undefined;
    const fetchImpl = mockFetch((url) => {
      seen = url;
      return { items: [] };
    });
    const result = await executeCalendarApiTool(
      "calendar_api_list_events",
      {
        calendarId: "primary",
        q: "standup",
        timeMin: "2026-01-01T00:00:00Z",
        timeMax: "2026-01-02T00:00:00Z",
      },
      { ...ctxBase, fetchImpl },
    );
    assert.equal(result.isOk(), true);
    assert.equal(seen?.searchParams.get("q"), "standup");
    assert.equal(seen?.searchParams.get("singleEvents"), "true");
  });

  it("creates, updates, and deletes events", async () => {
    const methods: string[] = [];
    const fetchImpl = mockFetch((_url, method) => {
      methods.push(method);
      return { id: "evt1" };
    });
    const created = await executeCalendarApiTool(
      "calendar_api_create_event",
      {
        summary: "Standup",
        start: { dateTime: "2026-01-01T10:00:00Z" },
        end: { dateTime: "2026-01-01T10:15:00Z" },
      },
      { ...ctxBase, fetchImpl },
    );
    const updated = await executeCalendarApiTool(
      "calendar_api_update_event",
      { eventId: "evt1", summary: "Standup 2" },
      { ...ctxBase, fetchImpl },
    );
    const deleted = await executeCalendarApiTool(
      "calendar_api_delete_event",
      { eventId: "evt1" },
      { ...ctxBase, fetchImpl },
    );
    assert.equal(created.isOk(), true);
    assert.equal(updated.isOk(), true);
    assert.equal(deleted.isOk(), true);
    assert.deepEqual(methods, ["POST", "PATCH", "DELETE"]);
  });

  it("rejects malformed start, end, and attendees", async () => {
    const fetchImpl = mockFetch(() => ({ id: "evt1" }));
    const badStart = await executeCalendarApiTool(
      "calendar_api_create_event",
      {
        summary: "Standup",
        start: { date: "2026-01-01", dateTime: "2026-01-01T10:00:00Z" },
        end: { dateTime: "2026-01-01T10:15:00Z" },
      },
      { ...ctxBase, fetchImpl },
    );
    const badAttendees = await executeCalendarApiTool(
      "calendar_api_update_event",
      { eventId: "evt1", attendees: [{ name: "Ada" }] },
      { ...ctxBase, fetchImpl },
    );
    assert.equal(badStart.isErr(), true);
    assert.equal(badAttendees.isErr(), true);
  });

  it("rejects event ids that are not URL-safe tokens", async () => {
    let called = false;
    const fetchImpl = mockFetch(() => {
      called = true;
      return { id: "evt1" };
    });
    const result = await executeCalendarApiTool(
      "calendar_api_get_event",
      { eventId: "../secret" },
      { ...ctxBase, fetchImpl },
    );
    assert.equal(result.isErr(), true);
    assert.equal(called, false);
  });

  it("accepts email-like calendar ids and keeps the request on the base path", async () => {
    let seen = "";
    const fetchImpl = mockFetch((url) => {
      seen = url.toString();
      return { items: [] };
    });
    const result = await executeCalendarApiTool(
      "calendar_api_list_events",
      { calendarId: "team@example.com" },
      { ...ctxBase, fetchImpl },
    );
    assert.equal(result.isOk(), true);
    assert.match(seen, /\/calendar\/v3\/calendars\/team%40example.com\/events/);
  });

  it("surfaces HTTP 401 so the proxy can refresh", async () => {
    const fetchImpl: GoogleFetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: 401, message: "Invalid Credentials" },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    const result = await executeCalendarApiTool(
      "calendar_api_list_calendars",
      {},
      { ...ctxBase, fetchImpl },
    );
    assert.equal(result.isErr(), true);
    if (result.isErr()) {
      assert.match(result.error.message, /401/);
    }
  });
});
