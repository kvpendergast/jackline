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

export async function googleApiRequest(input: {
  log: Logger;
  serverId: string;
  toolId: string;
  method: string;
  url: URL;
  headers: Record<string, string>;
  body?: string;
  fetchImpl?: GoogleFetch;
}): Promise<Result<{ status: number; json: unknown; text: string }, JacklineError>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const headers: Record<string, string> = {
      ...input.headers,
      Accept: "application/json",
    };
    const init: RequestInit = { method: input.method, headers };
    if (input.body !== undefined) {
      headers["Content-Type"] = "application/json";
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
