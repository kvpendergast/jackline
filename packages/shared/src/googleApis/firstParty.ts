import type { McpToolAnnotations } from "../mcp/advertisedTool.js";
import type { ToolHttpMethod } from "../types/tool.js";

/** Catalog keys for Google REST API servers (distinct from Workspace MCP). */
export const GMAIL_API_CONNECTOR_KEY = "gmail_api" as const;
export const GOOGLE_CALENDAR_API_CONNECTOR_KEY = "google_calendar_api" as const;

export const FIRST_PARTY_GOOGLE_API_CONNECTOR_KEYS = [
  GMAIL_API_CONNECTOR_KEY,
  GOOGLE_CALENDAR_API_CONNECTOR_KEY,
] as const;

export type FirstPartyGoogleApiConnectorKey =
  (typeof FIRST_PARTY_GOOGLE_API_CONNECTOR_KEYS)[number];

export type FirstPartyGoogleApiTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  httpMethod: ToolHttpMethod;
  pathTemplate: string;
  annotations: McpToolAnnotations;
};

const READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const ARCHIVE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const MUTATING: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const CREATE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

const DELETE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

const GMAIL_SEARCH_PROPS = {
  q: {
    type: "string",
    description:
      "Gmail search query using the same syntax as the Gmail search box (from:, after:, label:, etc.).",
  },
  maxResults: {
    type: "integer",
    minimum: 1,
    maximum: 100,
    description: "Page size (default 20, max 100).",
  },
  pageToken: {
    type: "string",
    description: "Page token from a previous search response.",
  },
  includeSpamTrash: {
    type: "boolean",
    description: "Include Spam and Trash (default false).",
  },
} as const;

/**
 * Curated Gmail REST tools. Names are prefixed `gmail_api_` so they never
 * collide with the official Gmail MCP server's tool names.
 */
export const GMAIL_API_TOOLS: readonly FirstPartyGoogleApiTool[] = [
  {
    name: "gmail_api_search_threads",
    description:
      "Search Gmail threads with Gmail q syntax. Returns thread ids, snippets, and a next page token. Does not use the Gmail MCP server.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: GMAIL_SEARCH_PROPS,
    },
    httpMethod: "GET",
    pathTemplate: "/gmail/v1/users/me/threads",
    annotations: { title: "Search Gmail threads", ...READ_ONLY },
  },
  {
    name: "gmail_api_search_messages",
    description:
      "Search Gmail messages with Gmail q syntax. Returns message ids, thread ids, and a next page token.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: GMAIL_SEARCH_PROPS,
    },
    httpMethod: "GET",
    pathTemplate: "/gmail/v1/users/me/messages",
    annotations: { title: "Search Gmail messages", ...READ_ONLY },
  },
  {
    name: "gmail_api_get_thread",
    description:
      "Get one Gmail thread: metadata (headers, labels) plus a decoded text body, size-capped. Does not return raw MIME.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["threadId"],
      properties: {
        threadId: { type: "string", description: "Gmail thread id." },
        maxBodyChars: {
          type: "integer",
          minimum: 1,
          maximum: 100_000,
          description: "Cap on decoded body characters (default 32768).",
        },
      },
    },
    httpMethod: "GET",
    pathTemplate: "/gmail/v1/users/me/threads/{threadId}",
    annotations: { title: "Get Gmail thread", ...READ_ONLY },
  },
  {
    name: "gmail_api_get_message",
    description:
      "Get one Gmail message: metadata (headers, labels) plus a decoded text body, size-capped. Does not return raw MIME.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["messageId"],
      properties: {
        messageId: { type: "string", description: "Gmail message id." },
        maxBodyChars: {
          type: "integer",
          minimum: 1,
          maximum: 100_000,
          description: "Cap on decoded body characters (default 32768).",
        },
      },
    },
    httpMethod: "GET",
    pathTemplate: "/gmail/v1/users/me/messages/{messageId}",
    annotations: { title: "Get Gmail message", ...READ_ONLY },
  },
  {
    name: "gmail_api_list_labels",
    description: "List Gmail labels (system and user) for the connected account.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    httpMethod: "GET",
    pathTemplate: "/gmail/v1/users/me/labels",
    annotations: { title: "List Gmail labels", ...READ_ONLY },
  },
  {
    name: "gmail_api_archive_threads",
    description:
      "Archive Gmail threads by removing only the INBOX label. Accepts a list of thread ids and returns per-thread results. Does not trash or delete.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["threadIds"],
      properties: {
        threadIds: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: { type: "string" },
          description: "Thread ids to archive (INBOX removed only).",
        },
      },
    },
    httpMethod: "POST",
    pathTemplate: "/gmail/v1/users/me/threads/{threadId}/modify",
    annotations: { title: "Archive Gmail threads", ...ARCHIVE },
  },
  {
    name: "gmail_api_modify_thread_labels",
    description:
      "Add or remove labels on Gmail threads. TRASH and SPAM are refused. Returns per-thread results.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["threadIds"],
      properties: {
        threadIds: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: { type: "string" },
        },
        addLabelIds: {
          type: "array",
          items: { type: "string" },
          description: "Label ids to add.",
        },
        removeLabelIds: {
          type: "array",
          items: { type: "string" },
          description: "Label ids to remove.",
        },
      },
    },
    httpMethod: "POST",
    pathTemplate: "/gmail/v1/users/me/threads/{threadId}/modify",
    annotations: { title: "Modify Gmail thread labels", ...MUTATING },
  },
];

export const GOOGLE_CALENDAR_API_TOOLS: readonly FirstPartyGoogleApiTool[] = [
  {
    name: "calendar_api_list_calendars",
    description:
      "List calendars on the connected Google account (CalendarList).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        maxResults: { type: "integer", minimum: 1, maximum: 250 },
        pageToken: { type: "string" },
      },
    },
    httpMethod: "GET",
    pathTemplate: "/users/me/calendarList",
    annotations: { title: "List Google calendars", ...READ_ONLY },
  },
  {
    name: "calendar_api_list_events",
    description:
      "List or search events on a calendar. Supports free-text q, timeMin/timeMax, and paging.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        calendarId: {
          type: "string",
          description: "Calendar id (default primary).",
        },
        q: { type: "string", description: "Free-text search." },
        timeMin: {
          type: "string",
          description: "Lower bound (RFC3339 timestamp).",
        },
        timeMax: {
          type: "string",
          description: "Upper bound (RFC3339 timestamp).",
        },
        maxResults: { type: "integer", minimum: 1, maximum: 250 },
        pageToken: { type: "string" },
        singleEvents: {
          type: "boolean",
          description: "Expand recurring events (default true).",
        },
      },
    },
    httpMethod: "GET",
    pathTemplate: "/calendars/{calendarId}/events",
    annotations: { title: "List Google Calendar events", ...READ_ONLY },
  },
  {
    name: "calendar_api_get_event",
    description: "Get one event by calendar id and event id.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["eventId"],
      properties: {
        calendarId: {
          type: "string",
          description: "Calendar id (default primary).",
        },
        eventId: { type: "string" },
      },
    },
    httpMethod: "GET",
    pathTemplate: "/calendars/{calendarId}/events/{eventId}",
    annotations: { title: "Get Google Calendar event", ...READ_ONLY },
  },
  {
    name: "calendar_api_create_event",
    description:
      "Create an event. start and end are Google Calendar EventDateTime objects ({ dateTime, timeZone } or { date }).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["summary", "start", "end"],
      properties: {
        calendarId: {
          type: "string",
          description: "Calendar id (default primary).",
        },
        summary: { type: "string" },
        description: { type: "string" },
        location: { type: "string" },
        start: { type: "object", additionalProperties: true },
        end: { type: "object", additionalProperties: true },
        attendees: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
      },
    },
    httpMethod: "POST",
    pathTemplate: "/calendars/{calendarId}/events",
    annotations: { title: "Create Google Calendar event", ...CREATE },
  },
  {
    name: "calendar_api_update_event",
    description:
      "Patch an existing event. Only provided fields are sent to Google.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["eventId"],
      properties: {
        calendarId: {
          type: "string",
          description: "Calendar id (default primary).",
        },
        eventId: { type: "string" },
        summary: { type: "string" },
        description: { type: "string" },
        location: { type: "string" },
        start: { type: "object", additionalProperties: true },
        end: { type: "object", additionalProperties: true },
        attendees: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
      },
    },
    httpMethod: "PATCH",
    pathTemplate: "/calendars/{calendarId}/events/{eventId}",
    annotations: { title: "Update Google Calendar event", ...MUTATING },
  },
  {
    name: "calendar_api_delete_event",
    description: "Delete an event by calendar id and event id.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["eventId"],
      properties: {
        calendarId: {
          type: "string",
          description: "Calendar id (default primary).",
        },
        eventId: { type: "string" },
      },
    },
    httpMethod: "DELETE",
    pathTemplate: "/calendars/{calendarId}/events/{eventId}",
    annotations: { title: "Delete Google Calendar event", ...DELETE },
  },
];

const TOOLS_BY_CONNECTOR: Record<
  FirstPartyGoogleApiConnectorKey,
  readonly FirstPartyGoogleApiTool[]
> = {
  gmail_api: GMAIL_API_TOOLS,
  google_calendar_api: GOOGLE_CALENDAR_API_TOOLS,
};

export function isFirstPartyGoogleApiConnector(
  connectorKey: string | null | undefined,
): connectorKey is FirstPartyGoogleApiConnectorKey {
  return (
    connectorKey === GMAIL_API_CONNECTOR_KEY ||
    connectorKey === GOOGLE_CALENDAR_API_CONNECTOR_KEY
  );
}

export function firstPartyGoogleApiTools(
  connectorKey: string | null | undefined,
): readonly FirstPartyGoogleApiTool[] | null {
  if (!isFirstPartyGoogleApiConnector(connectorKey)) return null;
  return TOOLS_BY_CONNECTOR[connectorKey];
}

export function firstPartyGoogleApiTool(
  connectorKey: string | null | undefined,
  toolName: string,
): FirstPartyGoogleApiTool | null {
  const tools = firstPartyGoogleApiTools(connectorKey);
  return tools?.find((tool) => tool.name === toolName) ?? null;
}
