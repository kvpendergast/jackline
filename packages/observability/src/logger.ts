import pino, { type DestinationStream, type Logger } from "pino";
import { withGcpStackTrace } from "./logFormatters.js";
import { activeTraceLogFields } from "./traceContext.js";

export type CreateLoggerOptions = {
  logLevel: string;
  nodeEnv: string;
  /** Stable service id on every line (e.g. jackline-api). Maps to jsonPayload.service. */
  service: string;
  /** Optional sink (tests). Defaults to stdout. */
  destination?: DestinationStream;
};

/**
 * Defence in depth: credential-shaped keys are censored even if a call site
 * logs a header bag, token response or config object by mistake. IDs such as
 * `secretId` / `connectionId` are not matched and stay queryable.
 */
const SENSITIVE_KEYS = [
  "authorization",
  "Authorization",
  "cookie",
  "Cookie",
  "set-cookie",
  "x-api-key",
  "password",
  "token",
  "accessToken",
  "refreshToken",
  "idToken",
  "access_token",
  "refresh_token",
  "id_token",
  "clientSecret",
  "client_secret",
  "apiKey",
  "api_key",
  "secret",
  "plaintext",
] as const;

export const LOG_REDACT_PATHS: string[] = SENSITIVE_KEYS.flatMap((key) => {
  const k = /^[A-Za-z_$][\w$]*$/.test(key) ? key : `["${key}"]`;
  const dot = k.startsWith("[") ? k : `.${k}`;
  return [k, `*${dot}`, `headers${dot}`, `*.headers${dot}`];
});

export function createLogger(options: CreateLoggerOptions): Logger {
  const isDev = options.nodeEnv === "development";

  return pino(
    {
      level: options.logLevel,
      base: {
        service: options.service,
      },
      redact: { paths: LOG_REDACT_PATHS, censor: "[REDACTED]" },
      serializers: {
        err: pino.stdSerializers.err,
      },
      formatters: {
        log(object) {
          return withGcpStackTrace(object, options.service);
        },
      },
      mixin() {
        return activeTraceLogFields();
      },
      ...(isDev
        ? {
            transport: {
              target: "pino-pretty",
              options: { colorize: true },
            },
          }
        : {}),
    },
    options.destination,
  );
}
