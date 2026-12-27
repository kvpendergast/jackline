import { isRecord } from "./mcpProtocol.js";

export const MCP_RESULT_TYPE_INPUT_REQUIRED = "input_required";
export const MCP_RESULT_TYPE_COMPLETE = "complete";

export type McpInputRequest = {
  method: string;
  params?: Record<string, unknown>;
};

export type McpInputRequiredResult = {
  resultType: typeof MCP_RESULT_TYPE_INPUT_REQUIRED;
  inputRequests?: Record<string, McpInputRequest>;
  requestState?: string;
  content?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
};

export function isInputRequiredResult(
  value: unknown,
): value is McpInputRequiredResult {
  return (
    isRecord(value) && value["resultType"] === MCP_RESULT_TYPE_INPUT_REQUIRED
  );
}

export function readInputRequests(
  value: unknown,
): Record<string, McpInputRequest> {
  if (!isRecord(value)) return {};
  const out: Record<string, McpInputRequest> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!isRecord(raw) || typeof raw["method"] !== "string") continue;
    const request: McpInputRequest = { method: raw["method"] };
    if (isRecord(raw["params"])) request.params = raw["params"];
    out[key] = request;
  }
  return out;
}

export function firstFormElicitation(
  inputRequests: Record<string, McpInputRequest>,
): { key: string; message: string; requestedSchema: Record<string, unknown> } | null {
  for (const [key, request] of Object.entries(inputRequests)) {
    if (request.method !== "elicitation/create") continue;
    const params = request.params ?? {};
    const mode = params["mode"];
    if (mode != null && mode !== "form") continue;
    const message =
      typeof params["message"] === "string"
        ? params["message"]
        : "Additional approval is required";
    const requestedSchema = isRecord(params["requestedSchema"])
      ? params["requestedSchema"]
      : { type: "object", properties: {} };
    return { key, message, requestedSchema };
  }
  return null;
}

export function elicitationChoices(
  requestedSchema: Record<string, unknown>,
): Array<{ value: string; label: string }> {
  const properties = isRecord(requestedSchema["properties"])
    ? requestedSchema["properties"]
    : {};
  const firstKey = Object.keys(properties)[0];
  if (!firstKey) return [];
  const field = properties[firstKey];
  if (!isRecord(field) || !Array.isArray(field["enum"])) return [];
  const names = Array.isArray(field["enumNames"]) ? field["enumNames"] : [];
  return field["enum"].flatMap((value, index) => {
    if (typeof value !== "string") return [];
    const label =
      typeof names[index] === "string" ? (names[index] as string) : value;
    return [{ value, label }];
  });
}
