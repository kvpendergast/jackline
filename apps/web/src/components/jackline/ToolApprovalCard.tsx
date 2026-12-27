import { useState } from "react";
import type { PublicToolApproval } from "@jackline/shared";
import { Button } from "@/components/ui/button";

function choicesFromSchema(
  schema: Record<string, unknown>,
): Array<{ value: string; label: string; field: string }> {
  const properties =
    schema["properties"] &&
    typeof schema["properties"] === "object" &&
    !Array.isArray(schema["properties"])
      ? (schema["properties"] as Record<string, unknown>)
      : {};
  const field = Object.keys(properties)[0];
  if (!field) return [];
  const def = properties[field];
  if (!def || typeof def !== "object" || Array.isArray(def)) return [];
  const record = def as Record<string, unknown>;
  if (!Array.isArray(record["enum"])) return [];
  const names = Array.isArray(record["enumNames"]) ? record["enumNames"] : [];
  return record["enum"].flatMap((value, index) => {
    if (typeof value !== "string") return [];
    const label = typeof names[index] === "string" ? names[index] : value;
    return [{ value, label, field }];
  });
}

export function ToolApprovalCard({
  approval,
  busy,
  onDecide,
}: {
  approval: PublicToolApproval;
  busy: boolean;
  onDecide: (input: {
    action: "accept" | "decline";
    content?: Record<string, unknown>;
  }) => Promise<void>;
}) {
  const choices = choicesFromSchema(approval.requestedSchema);
  const [error, setError] = useState<string | null>(null);

  async function decide(
    action: "accept" | "decline",
    content?: Record<string, unknown>,
  ) {
    setError(null);
    try {
      await onDecide(content ? { action, content } : { action });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Decision failed");
    }
  }

  return (
    <div className="space-y-3 border border-border bg-card p-4">
      <div>
        <p className="font-medium">{approval.toolName}</p>
        <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
          {approval.message}
        </p>
      </div>
      {approval.status === "pending" ? (
        <div className="flex flex-wrap gap-2">
          {choices
            .filter((choice) => choice.value !== "DENY_ONCE")
            .map((choice) => (
              <Button
                key={choice.value}
                size="sm"
                disabled={busy}
                onClick={() =>
                  void decide("accept", { [choice.field]: choice.value })
                }
              >
                {choice.label}
              </Button>
            ))}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("decline")}
          >
            Don&apos;t allow
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Status: {approval.status}</p>
      )}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
