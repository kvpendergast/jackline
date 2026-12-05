import { SpanStatusCode, trace } from "@opentelemetry/api";

export function setSpanAttributes(
  attributes: Record<string, string | number | boolean>,
): void {
  const span = trace.getActiveSpan();
  if (!span) return;

  for (const [key, value] of Object.entries(attributes)) {
    span.setAttribute(key, value);
  }
}

export function setHttpSpanStatus(status: number): void {
  const span = trace.getActiveSpan();
  if (!span) return;

  span.setAttribute("http.response.status_code", status);
  if (status >= 500) {
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
}

export function recordSpanException(error: Error): void {
  const span = trace.getActiveSpan();
  if (!span) return;

  span.recordException(error);
  span.setStatus({
    code: SpanStatusCode.ERROR,
    message: error.message,
  });
}

/**
 * Mark the active span failed for an error returned as a value (neverthrow)
 * rather than thrown. Only the stable error code is recorded: upstream error
 * messages can echo tool arguments or response bodies, so they stay in logs
 * (correlated by trace_id) and out of span data.
 */
export function markSpanError(error: { name?: string; code: string }): void {
  const span = trace.getActiveSpan();
  if (!span) return;

  span.setAttribute("jackline.error_code", error.code);
  span.recordException({ name: error.name ?? "JacklineError", message: error.code });
  span.setStatus({ code: SpanStatusCode.ERROR, message: error.code });
}
