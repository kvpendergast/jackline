const MAX_JSON_CHARS = 32_000;

export type AuditPayloadInput = {
  /** Raw tool-call arguments from the MCP client. */
  toolArgs?: unknown;
  /** Raw upstream tool result. */
  toolResult?: unknown;
  /** Jackline-generated, payload-free details (error code, retry-after). */
  details?: Record<string, unknown>;
};

export type AuditPayloadColumns = {
  requestArgs: unknown;
  responseBody: unknown;
};

function serializedLength(value: unknown): number | null {
  try {
    const raw = JSON.stringify(value);
    return raw === undefined ? null : Buffer.byteLength(raw, "utf8");
  } catch {
    return null;
  }
}

export function truncateJson(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    const raw = JSON.stringify(value);
    if (raw === undefined) return null;
    if (raw.length <= MAX_JSON_CHARS) return JSON.parse(raw) as unknown;
    return {
      truncated: true,
      preview: raw.slice(0, MAX_JSON_CHARS),
      originalBytes: raw.length,
    };
  } catch {
    return { unserializable: true, preview: String(value).slice(0, 500) };
  }
}

function resultIsError(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const flag = (value as { isError?: unknown }).isError;
  return typeof flag === "boolean" ? flag : undefined;
}

/**
 * Decide what an audit row stores for a tool call.
 *
 * Tool arguments and upstream results routinely carry user data (email
 * bodies, documents, tokens pasted into prompts), so by default only
 * metadata is kept: payload sizes, the upstream `isError` flag and
 * Jackline's own error details. Raw payloads are stored only when the
 * operator enables `JACKLINE_AUDIT_CAPTURE_PAYLOADS`.
 */
export function buildAuditPayloadColumns(
  input: AuditPayloadInput,
  capturePayloads: boolean,
): AuditPayloadColumns {
  const hasArgs = input.toolArgs !== undefined;
  const hasResult = input.toolResult !== undefined;

  if (capturePayloads) {
    return {
      requestArgs: hasArgs ? truncateJson(input.toolArgs) : null,
      responseBody: hasResult
        ? truncateJson(input.toolResult)
        : (input.details ?? null),
    };
  }

  if (!hasArgs && !hasResult) {
    return { requestArgs: null, responseBody: input.details ?? null };
  }

  const isError = hasResult ? resultIsError(input.toolResult) : undefined;
  return {
    requestArgs: null,
    responseBody: {
      ...(input.details ?? {}),
      payloadCaptured: false,
      ...(hasArgs ? { argsBytes: serializedLength(input.toolArgs) } : {}),
      ...(hasResult ? { resultBytes: serializedLength(input.toolResult) } : {}),
      ...(isError === undefined ? {} : { resultIsError: isError }),
    },
  };
}
