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

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * Decode HTML entities in one left-to-right pass so `&amp;lt;` stays `&lt;`
 * rather than becoming `<`.
 */
export function decodeHtmlEntities(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "&") {
      out += text[i];
      continue;
    }
    const semi = text.indexOf(";", i + 1);
    if (semi === -1 || semi - i > 10) {
      out += "&";
      continue;
    }
    const raw = text.slice(i + 1, semi);
    let decoded: string | undefined;
    if (raw[0] === "#") {
      const hex = raw[1] === "x" || raw[1] === "X";
      const digits = hex ? raw.slice(2) : raw.slice(1);
      const code = hex ? Number.parseInt(digits, 16) : Number.parseInt(digits, 10);
      if (
        digits.length > 0 &&
        Number.isFinite(code) &&
        code > 0 &&
        code <= 0x10ffff
      ) {
        decoded = String.fromCodePoint(code);
      }
    } else {
      decoded = NAMED_ENTITIES[raw.toLowerCase()];
    }
    if (decoded === undefined) {
      out += "&";
      continue;
    }
    out += decoded;
    i = semi;
  }
  return out;
}

function tagName(rawTag: string): { closing: boolean; name: string } {
  let i = 0;
  while (i < rawTag.length && (rawTag[i] === " " || rawTag[i] === "\t" || rawTag[i] === "\n" || rawTag[i] === "\r")) {
    i += 1;
  }
  let closing = false;
  if (rawTag[i] === "/") {
    closing = true;
    i += 1;
    while (i < rawTag.length && (rawTag[i] === " " || rawTag[i] === "\t")) {
      i += 1;
    }
  }
  let name = "";
  while (i < rawTag.length) {
    const ch = rawTag[i]!;
    const code = ch.charCodeAt(0);
    const ok =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57);
    if (!ok) break;
    name += ch.toLowerCase();
    i += 1;
  }
  return { closing, name };
}

function skipUntilClose(
  html: string,
  from: number,
  name: string,
): number {
  let i = from;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) return html.length;
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) return html.length;
    const parsed = tagName(html.slice(lt + 1, gt));
    if (parsed.closing && parsed.name === name) return gt + 1;
    i = gt + 1;
  }
  return html.length;
}

/**
 * Convert HTML to plain text without regex tag filters. Script/style bodies
 * are dropped, including end tags with trailing whitespace (`</script >`).
 */
export function htmlToPlainText(html: string): string {
  let stripped = "";
  let i = 0;
  while (i < html.length) {
    if (html[i] !== "<") {
      stripped += html[i];
      i += 1;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? html.length : end + 3;
      stripped += " ";
      continue;
    }
    const gt = html.indexOf(">", i + 1);
    if (gt === -1) {
      stripped += html.slice(i);
      break;
    }
    const parsed = tagName(html.slice(i + 1, gt));
    if (!parsed.closing && (parsed.name === "script" || parsed.name === "style")) {
      i = skipUntilClose(html, gt + 1, parsed.name);
      stripped += " ";
      continue;
    }
    stripped += " ";
    i = gt + 1;
  }
  return decodeHtmlEntities(stripped).replace(/\s+/g, " ").trim();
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
  const raw = (plain.join("\n").trim() || htmlToPlainText(html.join("\n"))).trim();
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
