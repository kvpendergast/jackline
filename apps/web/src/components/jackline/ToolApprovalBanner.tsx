import { useEffect, useState } from "react";
import type { PublicToolApproval } from "@jackline/shared";
import { jacklineApi } from "@/lib/jackline-api";
import { ToolApprovalCard } from "@/components/jackline/ToolApprovalCard";

export function ToolApprovalBanner({ tenantId }: { tenantId: string }) {
  const [items, setItems] = useState<PublicToolApproval[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const data = await jacklineApi.listToolApprovals(tenantId);
        if (!cancelled) {
          setItems(data.items.filter((item) => item.status === "pending"));
        }
      } catch {
        // Banner is best-effort; the dedicated page shows load errors.
      }
    }
    void load();
    const timer = setInterval(() => void load(), 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tenantId]);

  if (items.length === 0) return null;

  return (
    <div className="space-y-3 border-b border-border bg-card px-4 py-3">
      <p className="text-sm font-medium">Approval needed</p>
      {items.map((approval) => (
        <ToolApprovalCard
          key={approval.id}
          approval={approval}
          busy={busyId === approval.id}
          onDecide={async (decision) => {
            setBusyId(approval.id);
            try {
              await jacklineApi.decideToolApproval(
                tenantId,
                approval.id,
                decision,
              );
              setItems((current) =>
                current.filter((item) => item.id !== approval.id),
              );
            } finally {
              setBusyId(null);
            }
          }}
        />
      ))}
    </div>
  );
}
