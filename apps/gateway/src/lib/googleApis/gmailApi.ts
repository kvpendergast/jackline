import { err, ok, type Result } from "neverthrow";
import {
  BadRequestError,
  isInvalidUpstreamTokenError,
  type JacklineError,
} from "@jackline/shared";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Logger } from "pino";
import {
  clampMaxBodyChars,
  decodeGmailTextBody,
  headerMap,
} from "./decodeGmailBody.js";
import {
  googleApiRequest,
  joinGoogleApiUrl,
  jsonToolResult,
  optionalInt,
  optionalString,
  optionalStringArray,
  requireString,
  stringArray,
  type GoogleFetch,
} from "./googleHttp.js";

/** Archive removes only INBOX. Never add labels, never touch TRASH/SPAM. */
export const GMAIL_ARCHIVE_REMOVE_LABEL_IDS = ["INBOX"] as const;

const FORBIDDEN_LABELS = new Set(["TRASH", "SPAM"]);
const MAX_THREADS = 50;

export type GmailApiCallContext = {
  log: Logger;
  serverId: string;
  toolId: string;
  baseUrl: string;
  headers: Record<string, string>;
  fetchImpl?: GoogleFetch;
};

function encodeId(id: string): Result<string, JacklineError> {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    return err(new BadRequestError("Invalid Gmail id"));
  }
  return ok(encodeURIComponent(id));
}

async function gmailGet(
  ctx: GmailApiCallContext,
  path: string,
  query: Record<string, string | undefined>,
): Promise<Result<unknown, JacklineError>> {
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
    method: "GET",
    url,
    headers: ctx.headers,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  if (result.isErr()) return err(result.error);
  return ok(result.value.json);
}

async function gmailPostJson(
  ctx: GmailApiCallContext,
  path: string,
  body: unknown,
): Promise<Result<unknown, JacklineError>> {
  const joined = joinGoogleApiUrl(ctx.baseUrl, path);
  if (joined.isErr()) return err(joined.error);
  const result = await googleApiRequest({
    log: ctx.log,
    serverId: ctx.serverId,
    toolId: ctx.toolId,
    method: "POST",
    url: joined.value,
    headers: ctx.headers,
    body: JSON.stringify(body),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  if (result.isErr()) return err(result.error);
  return ok(result.value.json);
}

function searchQuery(
  args: Record<string, unknown>,
): Record<string, string | undefined> {
  return {
    q: optionalString(args, "q"),
    maxResults: String(optionalInt(args, "maxResults", 20, 100)),
    pageToken: optionalString(args, "pageToken"),
    includeSpamTrash:
      args["includeSpamTrash"] === true ? "true" : undefined,
  };
}

function summarizeMessage(
  message: Record<string, unknown>,
  maxBodyChars: number,
): Record<string, unknown> {
  const payload = message["payload"];
  const decoded = decodeGmailTextBody(payload, maxBodyChars);
  return {
    id: message["id"] ?? null,
    threadId: message["threadId"] ?? null,
    labelIds: message["labelIds"] ?? [],
    snippet: message["snippet"] ?? null,
    historyId: message["historyId"] ?? null,
    internalDate: message["internalDate"] ?? null,
    headers: headerMap(payload),
    bodyText: decoded.bodyText,
    bodyTruncated: decoded.bodyTruncated,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function forbiddenLabel(ids: string[]): string | null {
  for (const id of ids) {
    if (FORBIDDEN_LABELS.has(id.toUpperCase())) return id;
  }
  return null;
}

function isGmailAuthFailure(error: JacklineError): boolean {
  return (
    isInvalidUpstreamTokenError(error.message) ||
    /invalid_grant/i.test(error.message)
  );
}

async function modifyThreads(
  ctx: GmailApiCallContext,
  threadIds: string[],
  body: { addLabelIds?: string[]; removeLabelIds: string[] },
): Promise<Result<CallToolResult, JacklineError>> {
  const results: Array<{
    threadId: string;
    ok: boolean;
    error?: string;
  }> = [];
  for (const threadId of threadIds) {
    const encoded = encodeId(threadId);
    if (encoded.isErr()) {
      results.push({ threadId, ok: false, error: encoded.error.message });
      continue;
    }
    const modified = await gmailPostJson(
      ctx,
      `/gmail/v1/users/me/threads/${encoded.value}/modify`,
      body,
    );
    if (modified.isErr()) {
      // Auth failures must reach proxyGoogleApiToolCall so it can refresh once
      // and retry the whole batch. Archive is idempotent.
      if (isGmailAuthFailure(modified.error)) {
        return err(modified.error);
      }
      results.push({
        threadId,
        ok: false,
        error: modified.error.message,
      });
      continue;
    }
    results.push({ threadId, ok: true });
  }
  return ok(jsonToolResult({ results }));
}

export async function executeGmailApiTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: GmailApiCallContext,
): Promise<Result<CallToolResult, JacklineError>> {
  switch (toolName) {
    case "gmail_api_search_threads": {
      const listed = await gmailGet(
        ctx,
        "/gmail/v1/users/me/threads",
        searchQuery(args),
      );
      if (listed.isErr()) return err(listed.error);
      const row = asRecord(listed.value) ?? {};
      return ok(
        jsonToolResult({
          threads: row["threads"] ?? [],
          nextPageToken: row["nextPageToken"] ?? null,
          resultSizeEstimate: row["resultSizeEstimate"] ?? null,
        }),
      );
    }
    case "gmail_api_search_messages": {
      const listed = await gmailGet(
        ctx,
        "/gmail/v1/users/me/messages",
        searchQuery(args),
      );
      if (listed.isErr()) return err(listed.error);
      const row = asRecord(listed.value) ?? {};
      return ok(
        jsonToolResult({
          messages: row["messages"] ?? [],
          nextPageToken: row["nextPageToken"] ?? null,
          resultSizeEstimate: row["resultSizeEstimate"] ?? null,
        }),
      );
    }
    case "gmail_api_get_thread": {
      const threadId = requireString(args, "threadId");
      if (threadId.isErr()) return err(threadId.error);
      const encoded = encodeId(threadId.value);
      if (encoded.isErr()) return err(encoded.error);
      const got = await gmailGet(
        ctx,
        `/gmail/v1/users/me/threads/${encoded.value}`,
        { format: "full" },
      );
      if (got.isErr()) return err(got.error);
      const row = asRecord(got.value) ?? {};
      const maxBodyChars = clampMaxBodyChars(args["maxBodyChars"]);
      const messages = Array.isArray(row["messages"]) ? row["messages"] : [];
      return ok(
        jsonToolResult({
          id: row["id"] ?? threadId.value,
          historyId: row["historyId"] ?? null,
          messages: messages.flatMap((message) => {
            const rec = asRecord(message);
            return rec ? [summarizeMessage(rec, maxBodyChars)] : [];
          }),
        }),
      );
    }
    case "gmail_api_get_message": {
      const messageId = requireString(args, "messageId");
      if (messageId.isErr()) return err(messageId.error);
      const encoded = encodeId(messageId.value);
      if (encoded.isErr()) return err(encoded.error);
      const got = await gmailGet(
        ctx,
        `/gmail/v1/users/me/messages/${encoded.value}`,
        { format: "full" },
      );
      if (got.isErr()) return err(got.error);
      const rec = asRecord(got.value);
      if (!rec) {
        return err(new BadRequestError("Gmail message response was empty"));
      }
      return ok(
        jsonToolResult(
          summarizeMessage(rec, clampMaxBodyChars(args["maxBodyChars"])),
        ),
      );
    }
    case "gmail_api_list_labels": {
      const listed = await gmailGet(ctx, "/gmail/v1/users/me/labels", {});
      if (listed.isErr()) return err(listed.error);
      const row = asRecord(listed.value) ?? {};
      return ok(jsonToolResult({ labels: row["labels"] ?? [] }));
    }
    case "gmail_api_archive_threads": {
      const ids = stringArray(args, "threadIds");
      if (ids.isErr()) return err(ids.error);
      if (ids.value.length > MAX_THREADS) {
        return err(
          new BadRequestError(`threadIds is limited to ${MAX_THREADS} ids`),
        );
      }
      // Ignore any caller-supplied labels: archive only ever removes INBOX.
      return modifyThreads(ctx, ids.value, {
        removeLabelIds: [...GMAIL_ARCHIVE_REMOVE_LABEL_IDS],
      });
    }
    case "gmail_api_modify_thread_labels": {
      const ids = stringArray(args, "threadIds");
      if (ids.isErr()) return err(ids.error);
      if (ids.value.length > MAX_THREADS) {
        return err(
          new BadRequestError(`threadIds is limited to ${MAX_THREADS} ids`),
        );
      }
      const addLabelIds = optionalStringArray(args, "addLabelIds");
      const removeLabelIds = optionalStringArray(args, "removeLabelIds");
      if (addLabelIds.length === 0 && removeLabelIds.length === 0) {
        return err(
          new BadRequestError("Provide addLabelIds and/or removeLabelIds"),
        );
      }
      const blocked =
        forbiddenLabel(addLabelIds) ?? forbiddenLabel(removeLabelIds);
      if (blocked) {
        return err(
          new BadRequestError(
            `Label ${blocked} is not allowed on this tool (no trash or spam)`,
          ),
        );
      }
      const body: { addLabelIds?: string[]; removeLabelIds: string[] } = {
        removeLabelIds,
      };
      if (addLabelIds.length > 0) body.addLabelIds = addLabelIds;
      return modifyThreads(ctx, ids.value, body);
    }
    default:
      return err(new BadRequestError(`Unknown Gmail API tool "${toolName}"`));
  }
}
