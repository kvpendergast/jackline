import { err, ok, type Result } from "neverthrow";
import {
  BadRequestError,
  JacklineError,
  sanitizeUpstreamErrorDetail,
} from "@jackline/shared";
import type { Logger } from "pino";

export type GoogleFetch = (
  url: URL,
  init: RequestInit,
) => Promise<Response>;

export function joinGoogleApiUrl(
  baseUrl: string,
  path: string,
): Result<URL, JacklineError> {
  if (path.includes("..") || path.includes("\\") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) {
    return err(new BadRequestError("Invalid Google API path"));
  }
  try {
    const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
    const relative = path.startsWith("/") ? path.slice(1) : path;
    const url = new URL(relative, base);
    if (url.origin !== base.origin) {
      return err(new BadRequestError("Google API path left the configured base URL"));
    }
    if (base.pathname !== "/" && base.pathname !== "") {
      const prefix = base.pathname.replace(/\/$/, "");
      if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) {
        return err(
          new BadRequestError("Google API path left the configured base URL"),
        );
      }
    }
    return ok(url);
  } catch {
    return err(new BadRequestError("Invalid Google API URL"));
  }
}

function googleErrorPreview(status: number, text: string): string {
  let message = text;
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: unknown; status?: unknown };
    };
    if (typeof parsed.error?.message === "string") {
      message = parsed.error.message;
    }
  } catch {
    // keep raw
  }
  return sanitizeUpstreamErrorDetail(`Google API HTTP ${status}: ${message}`);
}

async function readCappedBytes(
  res: Response,
  maxBytes: number,
): Promise<{ bytes: Buffer; truncated: boolean }> {
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      return { bytes: buf.subarray(0, maxBytes), truncated: true };
    }
    return { bytes: buf, truncated: false };
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    const chunk = Buffer.from(value);
    if (total + chunk.length > maxBytes) {
      chunks.push(chunk.subarray(0, maxBytes - total));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(chunk);
    total += chunk.length;
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

export async function googleApiRequest(input: {
  log: Logger;
  serverId: string;
  toolId: string;
  method: string;
  url: URL;
  headers: Record<string, string>;
  body?: string;
  contentType?: string;
  accept?: string;
  fetchImpl?: GoogleFetch;
}): Promise<Result<{ status: number; json: unknown; text: string }, JacklineError>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const headers: Record<string, string> = {
      ...input.headers,
      Accept: input.accept ?? "application/json",
    };
    const init: RequestInit = { method: input.method, headers };
    if (input.body !== undefined) {
      headers["Content-Type"] = input.contentType ?? "application/json";
      init.body = input.body;
    }
    const res = await fetchImpl(input.url, init);
    const text = await res.text();
    if (!res.ok) {
      input.log.warn(
        {
          toolId: input.toolId,
          serverId: input.serverId,
          status: res.status,
          method: input.method,
        },
        "googleApiRequest upstream error status",
      );
      return err(
        new JacklineError("INTERNAL", googleErrorPreview(res.status, text)),
      );
    }
    if (!text) return ok({ status: res.status, json: null, text });
    try {
      return ok({
        status: res.status,
        json: JSON.parse(text) as unknown,
        text,
      });
    } catch {
      return ok({ status: res.status, json: null, text });
    }
  } catch (cause) {
    const error =
      cause instanceof JacklineError
        ? cause
        : new JacklineError("INTERNAL", "Google API request failed");
    return err(error);
  }
}

/** Download response bytes with a hard cap. Never logs the body. */
export async function googleApiDownload(input: {
  log: Logger;
  serverId: string;
  toolId: string;
  url: URL;
  headers: Record<string, string>;
  maxBytes: number;
  accept?: string;
  fetchImpl?: GoogleFetch;
}): Promise<
  Result<
    { status: number; bytes: Buffer; truncated: boolean; contentType: string | null },
    JacklineError
  >
> {
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const headers: Record<string, string> = {
      ...input.headers,
      Accept: input.accept ?? "*/*",
    };
    const res = await fetchImpl(input.url, { method: "GET", headers });
    if (!res.ok) {
      const preview = await readCappedBytes(res, 4_000);
      const text = preview.bytes.toString("utf8");
      input.log.warn(
        {
          toolId: input.toolId,
          serverId: input.serverId,
          status: res.status,
          method: "GET",
        },
        "googleApiDownload upstream error status",
      );
      return err(
        new JacklineError("INTERNAL", googleErrorPreview(res.status, text)),
      );
    }
    const capped = await readCappedBytes(res, input.maxBytes);
    return ok({
      status: res.status,
      bytes: capped.bytes,
      truncated: capped.truncated,
      contentType: res.headers.get("content-type"),
    });
  } catch (cause) {
    const error =
      cause instanceof JacklineError
        ? cause
        : new JacklineError("INTERNAL", "Google API request failed");
    return err(error);
  }
}

/**
 * Drive media writes use Google's upload URI on the same origin as the
 * configured Drive base (`/drive/v3` → `/upload/drive/v3`). Test bases keep
 * the same origin and prefix `/upload`.
 */
export function joinGoogleDriveUploadUrl(
  baseUrl: string,
  path: string,
): Result<URL, JacklineError> {
  try {
    const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
    const prefix = base.pathname.replace(/\/$/, "");
    if (prefix === "/drive/v3" || prefix.endsWith("/drive/v3")) {
      const uploadBase = `${base.origin}/upload/drive/v3`;
      return joinGoogleApiUrl(uploadBase, path);
    }
    const relative = path.startsWith("/") ? path : `/${path}`;
    return joinGoogleApiUrl(baseUrl, `/upload${relative}`);
  } catch {
    return err(new BadRequestError("Invalid Google API URL"));
  }
}

export function jsonToolResult(value: unknown): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

export function requireString(
  args: Record<string, unknown>,
  key: string,
): Result<string, JacklineError> {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    return err(new BadRequestError(`Missing ${key}`));
  }
  return ok(value.trim());
}

export function optionalString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function optionalInt(
  args: Record<string, unknown>,
  key: string,
  fallback: number,
  max: number,
): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const n = Math.floor(value);
  if (n < 1) return fallback;
  return Math.min(n, max);
}

export function stringArray(
  args: Record<string, unknown>,
  key: string,
): Result<string[], JacklineError> {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0) {
    return err(new BadRequestError(`${key} must be a non-empty array`));
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      return err(new BadRequestError(`${key} must contain non-empty strings`));
    }
    out.push(item.trim());
  }
  return ok(out);
}

export function optionalStringArray(
  args: Record<string, unknown>,
  key: string,
): string[] {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}
