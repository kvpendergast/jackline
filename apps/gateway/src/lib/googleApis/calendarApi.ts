import { err, ok, type Result } from "neverthrow";
import { BadRequestError, type JacklineError } from "@jackline/shared";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Logger } from "pino";
import {
  googleApiRequest,
  joinGoogleApiUrl,
  jsonToolResult,
  optionalInt,
  optionalString,
  requireString,
  type GoogleFetch,
} from "./googleHttp.js";

export type CalendarApiCallContext = {
  log: Logger;
  serverId: string;
  toolId: string;
  baseUrl: string;
  headers: Record<string, string>;
  fetchImpl?: GoogleFetch;
};

function calendarIdOf(args: Record<string, unknown>): string {
  return optionalString(args, "calendarId") ?? "primary";
}

function encodeSegment(value: string): Result<string, JacklineError> {
  if (value.includes("/") || value.includes("..") || value.includes("\\")) {
    return err(new BadRequestError("Invalid calendar or event id"));
  }
  return ok(encodeURIComponent(value));
}

async function calendarRequest(
  ctx: CalendarApiCallContext,
  method: string,
  path: string,
  query: Record<string, string | undefined>,
  body?: unknown,
): Promise<Result<{ status: number; json: unknown }, JacklineError>> {
  const joined = joinGoogleApiUrl(ctx.baseUrl, path);
  if (joined.isErr()) return err(joined.error);
  const url = joined.value;
  for (const [key, value] of Object.entries(query)) {
    if (value != null && value !== "") url.searchParams.set(key, value);
  }
  const result = await googleApiRequest({
    log: ctx.log,
    serverId: ctx.serverId,
    toolId: ctx.toolId,
    method,
    url,
    headers: ctx.headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  if (result.isErr()) return err(result.error);
  return ok({ status: result.value.status, json: result.value.json });
}

function eventWriteBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of [
    "summary",
    "description",
    "location",
    "start",
    "end",
    "attendees",
  ]) {
    if (args[key] !== undefined) body[key] = args[key];
  }
  return body;
}

export async function executeCalendarApiTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: CalendarApiCallContext,
): Promise<Result<CallToolResult, JacklineError>> {
  switch (toolName) {
    case "calendar_api_list_calendars": {
      const listed = await calendarRequest(ctx, "GET", "/users/me/calendarList", {
        maxResults: String(optionalInt(args, "maxResults", 100, 250)),
        pageToken: optionalString(args, "pageToken"),
      });
      if (listed.isErr()) return err(listed.error);
      return ok(jsonToolResult(listed.value.json ?? {}));
    }
    case "calendar_api_list_events": {
      const cal = encodeSegment(calendarIdOf(args));
      if (cal.isErr()) return err(cal.error);
      const listed = await calendarRequest(
        ctx,
        "GET",
        `/calendars/${cal.value}/events`,
        {
          q: optionalString(args, "q"),
          timeMin: optionalString(args, "timeMin"),
          timeMax: optionalString(args, "timeMax"),
          maxResults: String(optionalInt(args, "maxResults", 50, 250)),
          pageToken: optionalString(args, "pageToken"),
          singleEvents: args["singleEvents"] === false ? "false" : "true",
          ...(args["singleEvents"] === false ? {} : { orderBy: "startTime" }),
        },
      );
      if (listed.isErr()) return err(listed.error);
      return ok(jsonToolResult(listed.value.json ?? {}));
    }
    case "calendar_api_get_event": {
      const eventId = requireString(args, "eventId");
      if (eventId.isErr()) return err(eventId.error);
      const cal = encodeSegment(calendarIdOf(args));
      const event = encodeSegment(eventId.value);
      if (cal.isErr()) return err(cal.error);
      if (event.isErr()) return err(event.error);
      const got = await calendarRequest(
        ctx,
        "GET",
        `/calendars/${cal.value}/events/${event.value}`,
        {},
      );
      if (got.isErr()) return err(got.error);
      return ok(jsonToolResult(got.value.json ?? {}));
    }
    case "calendar_api_create_event": {
      const summary = requireString(args, "summary");
      if (summary.isErr()) return err(summary.error);
      if (args["start"] == null || args["end"] == null) {
        return err(new BadRequestError("start and end are required"));
      }
      const cal = encodeSegment(calendarIdOf(args));
      if (cal.isErr()) return err(cal.error);
      const created = await calendarRequest(
        ctx,
        "POST",
        `/calendars/${cal.value}/events`,
        {},
        eventWriteBody(args),
      );
      if (created.isErr()) return err(created.error);
      return ok(jsonToolResult(created.value.json ?? {}));
    }
    case "calendar_api_update_event": {
      const eventId = requireString(args, "eventId");
      if (eventId.isErr()) return err(eventId.error);
      const cal = encodeSegment(calendarIdOf(args));
      const event = encodeSegment(eventId.value);
      if (cal.isErr()) return err(cal.error);
      if (event.isErr()) return err(event.error);
      const body = eventWriteBody(args);
      if (Object.keys(body).length === 0) {
        return err(new BadRequestError("Provide at least one field to update"));
      }
      const updated = await calendarRequest(
        ctx,
        "PATCH",
        `/calendars/${cal.value}/events/${event.value}`,
        {},
        body,
      );
      if (updated.isErr()) return err(updated.error);
      return ok(jsonToolResult(updated.value.json ?? {}));
    }
    case "calendar_api_delete_event": {
      const eventId = requireString(args, "eventId");
      if (eventId.isErr()) return err(eventId.error);
      const cal = encodeSegment(calendarIdOf(args));
      const event = encodeSegment(eventId.value);
      if (cal.isErr()) return err(cal.error);
      if (event.isErr()) return err(event.error);
      const deleted = await calendarRequest(
        ctx,
        "DELETE",
        `/calendars/${cal.value}/events/${event.value}`,
        {},
      );
      if (deleted.isErr()) return err(deleted.error);
      return ok(
        jsonToolResult({
          deleted: true,
          calendarId: calendarIdOf(args),
          eventId: eventId.value,
        }),
      );
    }
    default:
      return err(
        new BadRequestError(`Unknown Google Calendar API tool "${toolName}"`),
      );
  }
}
