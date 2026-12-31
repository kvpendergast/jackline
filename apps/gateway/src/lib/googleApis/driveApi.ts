import { randomBytes } from "node:crypto";
import { err, ok, type Result } from "neverthrow";
import { BadRequestError, type JacklineError } from "@jackline/shared";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Logger } from "pino";
import {
  googleApiDownload,
  googleApiRequest,
  joinGoogleApiUrl,
  joinGoogleDriveUploadUrl,
  jsonToolResult,
  optionalInt,
  optionalString,
  requireString,
  type GoogleFetch,
} from "./googleHttp.js";

const FILE_ID = /^[A-Za-z0-9_-]+$/;
const DEFAULT_MAX_CHARS = 32_768;
const ABSOLUTE_MAX_CHARS = 100_000;
const MAX_CONTENT_CHARS = 100_000;
const MAX_NAME_CHARS = 256;
const MAX_QUERY_CHARS = 1_000;
const MAX_PAGE_TOKEN_CHARS = 2_048;
const LIST_FIELDS =
  "nextPageToken,files(id,name,mimeType,parents,modifiedTime,size,driveId)";
const META_FIELDS =
  "id,name,mimeType,parents,modifiedTime,size,driveId,trashed,md5Checksum";

const GOOGLE_DOC = "application/vnd.google-apps.document";
const GOOGLE_SHEET = "application/vnd.google-apps.spreadsheet";
const GOOGLE_SLIDES = "application/vnd.google-apps.presentation";
const GOOGLE_FOLDER = "application/vnd.google-apps.folder";

const TEXT_MIME_EXACT = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/csv",
  "application/xhtml+xml",
  "application/x-ndjson",
  "image/svg+xml",
]);

const WRITE_TEXT_MIME = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "text/xml",
  "application/json",
  "application/xml",
]);

export type DriveApiCallContext = {
  log: Logger;
  serverId: string;
  toolId: string;
  baseUrl: string;
  headers: Record<string, string>;
  fetchImpl?: GoogleFetch;
};

/** Map Google native types to the export MIME used by drive_api_read_file. */
export function driveExportMimeType(mimeType: string): string | null {
  if (mimeType === GOOGLE_DOC) return "text/plain";
  if (mimeType === GOOGLE_SHEET) return "text/csv";
  if (mimeType === GOOGLE_SLIDES) return "text/plain";
  return null;
}

export function isTextLikeDriveMime(mimeType: string): boolean {
  const mime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("text/")) return true;
  return TEXT_MIME_EXACT.has(mime);
}

export function clampMaxChars(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_MAX_CHARS;
  }
  const n = Math.floor(value);
  if (n < 1) return DEFAULT_MAX_CHARS;
  return Math.min(n, ABSOLUTE_MAX_CHARS);
}

function encodeFileId(id: string): Result<string, JacklineError> {
  if (!FILE_ID.test(id)) {
    return err(new BadRequestError("Invalid Drive id"));
  }
  return ok(encodeURIComponent(id));
}

function requireFileId(
  args: Record<string, unknown>,
  key: string,
): Result<string, JacklineError> {
  const raw = requireString(args, key);
  if (raw.isErr()) return raw;
  if (!FILE_ID.test(raw.value)) {
    return err(new BadRequestError(`Invalid ${key}`));
  }
  return raw;
}

function optionalFileId(
  args: Record<string, unknown>,
  key: string,
): Result<string | undefined, JacklineError> {
  const value = optionalString(args, key);
  if (value === undefined) return ok(undefined);
  if (!FILE_ID.test(value)) {
    return err(new BadRequestError(`Invalid ${key}`));
  }
  return ok(value);
}

function requireName(args: Record<string, unknown>): Result<string, JacklineError> {
  const name = requireString(args, "name");
  if (name.isErr()) return name;
  if (name.value.length > MAX_NAME_CHARS) {
    return err(new BadRequestError(`name is limited to ${MAX_NAME_CHARS} characters`));
  }
  if (/[\u0000-\u001f]/.test(name.value)) {
    return err(new BadRequestError("name contains invalid characters"));
  }
  return name;
}

function requireContent(
  args: Record<string, unknown>,
): Result<string, JacklineError> {
  const value = args["content"];
  if (typeof value !== "string") {
    return err(new BadRequestError("Missing content"));
  }
  if (value.length > MAX_CONTENT_CHARS) {
    return err(
      new BadRequestError(`content is limited to ${MAX_CONTENT_CHARS} characters`),
    );
  }
  return ok(value);
}

function optionalQuery(args: Record<string, unknown>): Result<string | undefined, JacklineError> {
  const q = optionalString(args, "q");
  if (q === undefined) return ok(undefined);
  if (q.length > MAX_QUERY_CHARS) {
    return err(new BadRequestError(`q is limited to ${MAX_QUERY_CHARS} characters`));
  }
  if (q.includes("\u0000")) {
    return err(new BadRequestError("Invalid q"));
  }
  return ok(q);
}

function optionalPageToken(
  args: Record<string, unknown>,
): Result<string | undefined, JacklineError> {
  const token = optionalString(args, "pageToken");
  if (token === undefined) return ok(undefined);
  if (token.length > MAX_PAGE_TOKEN_CHARS || /[\u0000-\u001f]/.test(token)) {
    return err(new BadRequestError("Invalid pageToken"));
  }
  return ok(token);
}

function writeMimeType(args: Record<string, unknown>): Result<string, JacklineError> {
  const raw = optionalString(args, "mimeType") ?? "text/plain";
  const mime = raw.toLowerCase();
  // Allowlist only: a free-form text/* value can carry CR/LF into multipart headers.
  if (!WRITE_TEXT_MIME.has(mime)) {
    return err(
      new BadRequestError(
        "mimeType must be one of text/plain, text/markdown, text/csv, text/html, text/xml, application/json, application/xml",
      ),
    );
  }
  return ok(mime);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function listQuery(input: {
  q?: string | undefined;
  pageSize: number;
  pageToken?: string | undefined;
}): Record<string, string | undefined> {
  return {
    q: input.q,
    pageSize: String(input.pageSize),
    pageToken: input.pageToken,
    fields: LIST_FIELDS,
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    corpora: "allDrives",
  };
}

async function driveJson(
  ctx: DriveApiCallContext,
  method: string,
  path: string,
  query: Record<string, string | undefined>,
  body?: unknown,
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
    method,
    url,
    headers: ctx.headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  if (result.isErr()) return err(result.error);
  return ok(result.value.json);
}

async function driveUpload(
  ctx: DriveApiCallContext,
  method: string,
  path: string,
  query: Record<string, string | undefined>,
  body: string,
  contentType: string,
): Promise<Result<unknown, JacklineError>> {
  const joined = joinGoogleDriveUploadUrl(ctx.baseUrl, path);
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
    body,
    contentType,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  if (result.isErr()) return err(result.error);
  return ok(result.value.json);
}

function multipartBody(
  metadata: Record<string, unknown>,
  content: string,
  mediaType: string,
): { body: string; contentType: string } {
  let boundary = `jackline_drive_${randomBytes(12).toString("hex")}`;
  while (content.includes(boundary)) {
    boundary = `jackline_drive_${randomBytes(12).toString("hex")}`;
  }
  const body =
    `--${boundary}\r\n` +
    "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mediaType}; charset=UTF-8\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`;
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

function capText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

function decodeTextBytes(bytes: Buffer): Result<string, JacklineError> {
  if (bytes.includes(0)) {
    return err(
      new BadRequestError(
        "Cannot read binary file content. This tool only returns text.",
      ),
    );
  }
  return ok(bytes.toString("utf8"));
}

async function getMetadata(
  ctx: DriveApiCallContext,
  fileId: string,
): Promise<Result<Record<string, unknown>, JacklineError>> {
  const encoded = encodeFileId(fileId);
  if (encoded.isErr()) return err(encoded.error);
  const got = await driveJson(ctx, "GET", `/files/${encoded.value}`, {
    fields: META_FIELDS,
    supportsAllDrives: "true",
  });
  if (got.isErr()) return err(got.error);
  const rec = asRecord(got.value);
  if (!rec) {
    return err(new BadRequestError("Drive file metadata was empty"));
  }
  return ok(rec);
}

export async function executeDriveApiTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: DriveApiCallContext,
): Promise<Result<CallToolResult, JacklineError>> {
  switch (toolName) {
    case "drive_api_search_files": {
      const q = optionalQuery(args);
      if (q.isErr()) return err(q.error);
      const pageToken = optionalPageToken(args);
      if (pageToken.isErr()) return err(pageToken.error);
      const listed = await driveJson(
        ctx,
        "GET",
        "/files",
        listQuery({
          q: q.value,
          pageSize: optionalInt(args, "pageSize", 20, 100),
          pageToken: pageToken.value,
        }),
      );
      if (listed.isErr()) return err(listed.error);
      const row = asRecord(listed.value) ?? {};
      return ok(
        jsonToolResult({
          files: row["files"] ?? [],
          nextPageToken: row["nextPageToken"] ?? null,
        }),
      );
    }
    case "drive_api_get_file": {
      const fileId = requireFileId(args, "fileId");
      if (fileId.isErr()) return err(fileId.error);
      const meta = await getMetadata(ctx, fileId.value);
      if (meta.isErr()) return err(meta.error);
      return ok(jsonToolResult(meta.value));
    }
    case "drive_api_read_file": {
      const fileId = requireFileId(args, "fileId");
      if (fileId.isErr()) return err(fileId.error);
      const meta = await getMetadata(ctx, fileId.value);
      if (meta.isErr()) return err(meta.error);
      const mimeType =
        typeof meta.value["mimeType"] === "string" ? meta.value["mimeType"] : "";
      if (mimeType === GOOGLE_FOLDER) {
        return err(
          new BadRequestError(
            "File is a folder; use drive_api_list_folder to list children",
          ),
        );
      }
      const exportMime = driveExportMimeType(mimeType);
      if (!exportMime && !isTextLikeDriveMime(mimeType)) {
        return err(
          new BadRequestError(
            `Cannot read binary file (mimeType: ${mimeType || "unknown"}). This tool only returns text.`,
          ),
        );
      }
      const encoded = encodeFileId(fileId.value);
      if (encoded.isErr()) return err(encoded.error);
      const maxChars = clampMaxChars(args["maxChars"]);
      const maxBytes = maxChars * 4 + 4;
      const path = exportMime
        ? `/files/${encoded.value}/export`
        : `/files/${encoded.value}`;
      const joined = joinGoogleApiUrl(ctx.baseUrl, path);
      if (joined.isErr()) return err(joined.error);
      const url = joined.value;
      url.searchParams.set("supportsAllDrives", "true");
      if (exportMime) {
        url.searchParams.set("mimeType", exportMime);
      } else {
        url.searchParams.set("alt", "media");
      }
      const downloaded = await googleApiDownload({
        log: ctx.log,
        serverId: ctx.serverId,
        toolId: ctx.toolId,
        url,
        headers: ctx.headers,
        maxBytes,
        accept: exportMime ?? "text/plain, text/csv, */*",
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      if (downloaded.isErr()) return err(downloaded.error);
      const decoded = decodeTextBytes(downloaded.value.bytes);
      if (decoded.isErr()) return err(decoded.error);
      const capped = capText(decoded.value, maxChars);
      return ok(
        jsonToolResult({
          id: meta.value["id"] ?? fileId.value,
          name: meta.value["name"] ?? null,
          mimeType,
          exportMimeType: exportMime,
          content: capped.text,
          truncated: capped.truncated || downloaded.value.truncated,
        }),
      );
    }
    case "drive_api_list_folder": {
      const folder = optionalFileId(args, "folderId");
      if (folder.isErr()) return err(folder.error);
      const pageToken = optionalPageToken(args);
      if (pageToken.isErr()) return err(pageToken.error);
      const folderId = folder.value ?? "root";
      const listed = await driveJson(
        ctx,
        "GET",
        "/files",
        listQuery({
          q: `'${folderId}' in parents and trashed = false`,
          pageSize: optionalInt(args, "pageSize", 20, 100),
          pageToken: pageToken.value,
        }),
      );
      if (listed.isErr()) return err(listed.error);
      const row = asRecord(listed.value) ?? {};
      return ok(
        jsonToolResult({
          folderId,
          files: row["files"] ?? [],
          nextPageToken: row["nextPageToken"] ?? null,
        }),
      );
    }
    case "drive_api_create_folder": {
      const name = requireName(args);
      if (name.isErr()) return err(name.error);
      const parent = optionalFileId(args, "parentId");
      if (parent.isErr()) return err(parent.error);
      const body: Record<string, unknown> = {
        name: name.value,
        mimeType: GOOGLE_FOLDER,
      };
      if (parent.value) body["parents"] = [parent.value];
      const created = await driveJson(
        ctx,
        "POST",
        "/files",
        { supportsAllDrives: "true", fields: META_FIELDS },
        body,
      );
      if (created.isErr()) return err(created.error);
      return ok(jsonToolResult(created.value ?? {}));
    }
    case "drive_api_create_file": {
      const name = requireName(args);
      if (name.isErr()) return err(name.error);
      const content = requireContent(args);
      if (content.isErr()) return err(content.error);
      const parent = optionalFileId(args, "parentId");
      if (parent.isErr()) return err(parent.error);
      const convert = args["convertToGoogleDoc"] === true;
      const media = convert ? ok("text/plain") : writeMimeType(args);
      if (media.isErr()) return err(media.error);
      const metadata: Record<string, unknown> = { name: name.value };
      if (parent.value) metadata["parents"] = [parent.value];
      if (convert) metadata["mimeType"] = GOOGLE_DOC;
      const multipart = multipartBody(metadata, content.value, media.value);
      const created = await driveUpload(
        ctx,
        "POST",
        "/files",
        {
          uploadType: "multipart",
          supportsAllDrives: "true",
          fields: META_FIELDS,
        },
        multipart.body,
        multipart.contentType,
      );
      if (created.isErr()) return err(created.error);
      return ok(jsonToolResult(created.value ?? {}));
    }
    case "drive_api_update_file_content": {
      const fileId = requireFileId(args, "fileId");
      if (fileId.isErr()) return err(fileId.error);
      const content = requireContent(args);
      if (content.isErr()) return err(content.error);
      const media = writeMimeType(args);
      if (media.isErr()) return err(media.error);
      const encoded = encodeFileId(fileId.value);
      if (encoded.isErr()) return err(encoded.error);
      const updated = await driveUpload(
        ctx,
        "PATCH",
        `/files/${encoded.value}`,
        {
          uploadType: "media",
          supportsAllDrives: "true",
          fields: META_FIELDS,
        },
        content.value,
        `${media.value}; charset=UTF-8`,
      );
      if (updated.isErr()) return err(updated.error);
      return ok(jsonToolResult(updated.value ?? {}));
    }
    case "drive_api_rename_file": {
      const fileId = requireFileId(args, "fileId");
      if (fileId.isErr()) return err(fileId.error);
      const name = requireName(args);
      if (name.isErr()) return err(name.error);
      const encoded = encodeFileId(fileId.value);
      if (encoded.isErr()) return err(encoded.error);
      const renamed = await driveJson(
        ctx,
        "PATCH",
        `/files/${encoded.value}`,
        { supportsAllDrives: "true", fields: META_FIELDS },
        { name: name.value },
      );
      if (renamed.isErr()) return err(renamed.error);
      return ok(jsonToolResult(renamed.value ?? {}));
    }
    case "drive_api_move_file": {
      const fileId = requireFileId(args, "fileId");
      if (fileId.isErr()) return err(fileId.error);
      const parent = requireFileId(args, "parentId");
      if (parent.isErr()) return err(parent.error);
      const meta = await getMetadata(ctx, fileId.value);
      if (meta.isErr()) return err(meta.error);
      const current = Array.isArray(meta.value["parents"])
        ? meta.value["parents"].filter(
            (item): item is string => typeof item === "string" && FILE_ID.test(item),
          )
        : [];
      if (current.length === 0) {
        return err(
          new BadRequestError(
            "Drive file has no parent folders to move from",
          ),
        );
      }
      if (current.length === 1 && current[0] === parent.value) {
        return ok(jsonToolResult(meta.value));
      }
      const encoded = encodeFileId(fileId.value);
      if (encoded.isErr()) return err(encoded.error);
      const moved = await driveJson(
        ctx,
        "PATCH",
        `/files/${encoded.value}`,
        {
          supportsAllDrives: "true",
          addParents: parent.value,
          removeParents: current.join(","),
          fields: META_FIELDS,
        },
        {},
      );
      if (moved.isErr()) return err(moved.error);
      return ok(jsonToolResult(moved.value ?? {}));
    }
    default:
      return err(new BadRequestError(`Unknown Google Drive API tool "${toolName}"`));
  }
}
