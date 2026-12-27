import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { PublicToolApproval } from "@jackline/shared";
import { useAuth } from "@/components/auth-provider";
import { PageHeader } from "@/components/jackline/PageHeader";
import { ToolApprovalCard } from "@/components/jackline/ToolApprovalCard";
import { ApiError } from "@/lib/api";
import { jacklineApi } from "@/lib/jackline-api";

export function ToolApprovalsPage() {
  const { tenantId } = useAuth();
  const [params] = useSearchParams();
  const focusId = params.get("id");
  const [items, setItems] = useState<PublicToolApproval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function load() {
    if (!tenantId) return;
    setError(null);
    try {
      const data = await jacklineApi.listToolApprovals(tenantId);
      setItems(data.items);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load approvals");
    }
  }

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [tenantId]);

  const pending = items.filter((item) => item.status === "pending");
  const focused = focusId
    ? pending.filter((item) => item.id === focusId)
    : pending;
  const shown = focused.length > 0 ? focused : pending;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Approvals"
        title="Tool approvals"
        description="Allow or decline upstream actions that need your confirmation, such as sending mail or creating a shared calendar event."
      />
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No pending approvals.</p>
      ) : (
        <div className="space-y-3">
          {shown.map((approval) => (
            <ToolApprovalCard
              key={approval.id}
              approval={approval}
              busy={busyId === approval.id}
              onDecide={async (decision) => {
                if (!tenantId) return;
                setBusyId(approval.id);
                try {
                  await jacklineApi.decideToolApproval(
                    tenantId,
                    approval.id,
                    decision,
                  );
                  await load();
                } finally {
                  setBusyId(null);
                }
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
