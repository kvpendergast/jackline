const DEFAULT_MAX_BODY_CHARS = 32_768;
const ABSOLUTE_MAX_BODY_CHARS = 100_000;

export function clampMaxBodyChars(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_MAX_BODY_CHARS;
  }
  const n = Math.floor(value);
  if (n < 1) return DEFAULT_MAX_BODY_CHARS;
  return Math.min(n, ABSOLUTE_MAX_BODY_CHARS);
}

export function decodeGmailBase64Url(data: string): string {
  const padded = data.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, "base64").toString("utf8");
}

type GmailPart = {
  mimeType?: unknown;
  body?: { data?: unknown; size?: unknown };
  parts?: unknown;
};

function asPart(value: unknown): GmailPart | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as GmailPart;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function collectBodies(
  part: GmailPart,
  plain: string[],
  html: string[],
): void {
  const mime =
    typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
  const data = part.body && typeof part.body.data === "string" ? part.body.data : null;
  if (data) {
    const decoded = decodeGmailBase64Url(data);
    if (mime === "text/plain" || mime === "") plain.push(decoded);
    else if (mime === "text/html") html.push(decoded);
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      const nested = asPart(child);
      if (nested) collectBodies(nested, plain, html);
    }
  }
}

/**
 * Decode a Gmail payload into a size-capped text body.
 * Prefers text/plain; falls back to stripped text/html. Never returns raw MIME.
 */
export function decodeGmailTextBody(
  payload: unknown,
  maxChars: number,
): { bodyText: string; bodyTruncated: boolean } {
  const part = asPart(payload);
  if (!part) return { bodyText: "", bodyTruncated: false };
  const plain: string[] = [];
  const html: string[] = [];
  collectBodies(part, plain, html);
  const raw = (plain.join("\n").trim() || stripHtml(html.join("\n"))).trim();
  if (raw.length <= maxChars) {
    return { bodyText: raw, bodyTruncated: false };
  }
  return { bodyText: raw.slice(0, maxChars), bodyTruncated: true };
}

export function headerMap(
  payload: unknown,
): Record<string, string> {
  const part = asPart(payload) as
    | (GmailPart & { headers?: unknown })
    | null;
  const headers = part && Array.isArray(part.headers) ? part.headers : [];
  const out: Record<string, string> = {};
  for (const header of headers) {
    if (header == null || typeof header !== "object") continue;
    const name = (header as { name?: unknown }).name;
    const value = (header as { value?: unknown }).value;
    if (typeof name !== "string" || typeof value !== "string") continue;
    const key = name.toLowerCase();
    if (
      key === "from" ||
      key === "to" ||
      key === "cc" ||
      key === "subject" ||
      key === "date" ||
      key === "message-id"
    ) {
      out[key] = value;
    }
  }
  return out;
}
