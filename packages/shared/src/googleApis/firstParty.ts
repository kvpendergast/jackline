import type { McpToolAnnotations } from "../mcp/advertisedTool.js";
import type { ToolHttpMethod } from "../types/tool.js";

/** Catalog keys for Google REST API servers (distinct from Workspace MCP). */
export const GMAIL_API_CONNECTOR_KEY = "gmail_api" as const;
export const GOOGLE_CALENDAR_API_CONNECTOR_KEY = "google_calendar_api" as const;
export const GOOGLE_DRIVE_API_CONNECTOR_KEY = "google_drive_api" as const;

export const FIRST_PARTY_GOOGLE_API_CONNECTOR_KEYS = [
  GMAIL_API_CONNECTOR_KEY,
  GOOGLE_CALENDAR_API_CONNECTOR_KEY,
  GOOGLE_DRIVE_API_CONNECTOR_KEY,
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

const DRIVE_FILE_ID = {
  type: "string",
  description: "Drive file or folder id.",
} as const;

const DRIVE_PAGE = {
  pageSize: {
    type: "integer",
    minimum: 1,
    maximum: 100,
    description: "Page size (default 20, max 100).",
  },
  pageToken: {
    type: "string",
    description: "Page token from a previous list or search response.",
  },
} as const;

/**
 * Curated Drive REST tools. Names are prefixed `drive_api_` so they never
 * collide with the official Drive MCP server's tool names.
 * No delete, trash, sharing, or ownership tools.
 */
export const GOOGLE_DRIVE_API_TOOLS: readonly FirstPartyGoogleApiTool[] = [
  {
    name: "drive_api_search_files",
    description:
      "Search Drive files with Drive q syntax. Pages results, returns a limited field set, and includes shared-drive items. Does not use the Drive MCP server.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        q: {
          type: "string",
          description:
            "Drive search query (name contains, mimeType, fullText contains, modifiedTime, etc.).",
        },
        ...DRIVE_PAGE,
      },
    },
    httpMethod: "GET",
    pathTemplate: "/files",
    annotations: { title: "Search Drive files", ...READ_ONLY },
  },
  {
    name: "drive_api_get_file",
    description:
      "Get metadata for one Drive file or folder. Does not return file content.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["fileId"],
      properties: {
        fileId: DRIVE_FILE_ID,
      },
    },
    httpMethod: "GET",
    pathTemplate: "/files/{fileId}",
    annotations: { title: "Get Drive file metadata", ...READ_ONLY },
  },
  {
    name: "drive_api_read_file",
    description:
      "Read file content as text. Google Docs export as text/plain, Sheets as text/csv (first sheet), and Slides as text/plain. Other text-like files are downloaded. Output is size-capped. Binary files are refused.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["fileId"],
      properties: {
        fileId: DRIVE_FILE_ID,
        maxChars: {
          type: "integer",
          minimum: 1,
          maximum: 100_000,
          description: "Cap on returned characters (default 32768).",
        },
      },
    },
    httpMethod: "GET",
    pathTemplate: "/files/{fileId}",
    annotations: { title: "Read Drive file content", ...READ_ONLY },
  },
  {
    name: "drive_api_list_folder",
    description:
      "List children of a Drive folder. Defaults to My Drive root. Pages results and includes shared-drive items.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        folderId: {
          type: "string",
          description: "Folder id (default root).",
        },
        ...DRIVE_PAGE,
      },
    },
    httpMethod: "GET",
    pathTemplate: "/files",
    annotations: { title: "List Drive folder children", ...READ_ONLY },
  },
  {
    name: "drive_api_create_folder",
    description: "Create a folder, optionally inside a parent folder.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        name: { type: "string", description: "Folder name." },
        parentId: {
          type: "string",
          description: "Parent folder id. Omit to create in My Drive root.",
        },
      },
    },
    httpMethod: "POST",
    pathTemplate: "/files",
    annotations: { title: "Create Drive folder", ...CREATE },
  },
  {
    name: "drive_api_create_file",
    description:
      "Create a file with text content, optionally converting it to a Google Doc, in a given parent folder.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "content"],
      properties: {
        name: { type: "string", description: "File name." },
        content: { type: "string", description: "UTF-8 text content." },
        parentId: {
          type: "string",
          description: "Parent folder id. Omit to create in My Drive root.",
        },
        mimeType: {
          type: "string",
          description:
            "Media type of the uploaded text (default text/plain). Ignored when convertToGoogleDoc is true.",
        },
        convertToGoogleDoc: {
          type: "boolean",
          description:
            "When true, upload as text/plain and convert to a Google Doc.",
        },
      },
    },
    httpMethod: "POST",
    pathTemplate: "/files",
    annotations: { title: "Create Drive file", ...CREATE },
  },
  {
    name: "drive_api_update_file_content",
    description: "Replace a file's text content. Does not change sharing or parents.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["fileId", "content"],
      properties: {
        fileId: DRIVE_FILE_ID,
        content: { type: "string", description: "UTF-8 text content." },
        mimeType: {
          type: "string",
          description: "Media type of the uploaded text (default text/plain).",
        },
      },
    },
    httpMethod: "PATCH",
    pathTemplate: "/files/{fileId}",
    annotations: { title: "Update Drive file content", ...MUTATING },
  },
  {
    name: "drive_api_rename_file",
    description: "Rename a Drive file or folder.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["fileId", "name"],
      properties: {
        fileId: DRIVE_FILE_ID,
        name: { type: "string", description: "New name." },
      },
    },
    httpMethod: "PATCH",
    pathTemplate: "/files/{fileId}",
    annotations: { title: "Rename Drive file", ...MUTATING },
  },
  {
    name: "drive_api_move_file",
    description:
      "Move a Drive file or folder by changing its parents to the given folder.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["fileId", "parentId"],
      properties: {
        fileId: DRIVE_FILE_ID,
        parentId: {
          type: "string",
          description: "Destination folder id.",
        },
      },
    },
    httpMethod: "PATCH",
    pathTemplate: "/files/{fileId}",
    annotations: { title: "Move Drive file", ...MUTATING },
  },
];

const TOOLS_BY_CONNECTOR: Record<
  FirstPartyGoogleApiConnectorKey,
  readonly FirstPartyGoogleApiTool[]
> = {
  gmail_api: GMAIL_API_TOOLS,
  google_calendar_api: GOOGLE_CALENDAR_API_TOOLS,
  google_drive_api: GOOGLE_DRIVE_API_TOOLS,
};

export function isFirstPartyGoogleApiConnector(
  connectorKey: string | null | undefined,
): connectorKey is FirstPartyGoogleApiConnectorKey {
  return (
    connectorKey === GMAIL_API_CONNECTOR_KEY ||
    connectorKey === GOOGLE_CALENDAR_API_CONNECTOR_KEY ||
    connectorKey === GOOGLE_DRIVE_API_CONNECTOR_KEY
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
