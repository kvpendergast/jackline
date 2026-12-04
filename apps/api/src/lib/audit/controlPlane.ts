import type { Logger } from "pino";
import { auditEvents, db } from "@jackline/db";

/**
 * Sensitive control-plane actions are recorded in `audit_events` until the
 * dedicated activity log lands (rollout step 6). Ids only, never secret
 * values or emails. Failures are logged, never thrown: auditing must not turn
 * a refused action into a 500.
 */
export async function writeControlPlaneAudit(
  log: Logger,
  entry: {
    tenantId: string;
    requestId: string;
    action: string;
    outcome: "allow" | "deny";
    /** User the action is about (defaults to the actor in the audit list). */
    subjectUserId: string;
    reason: string;
  },
): Promise<void> {
  try {
    await db.insert(auditEvents).values({
      tenantId: entry.tenantId,
      userId: entry.subjectUserId,
      toolName: entry.action,
      outcome: entry.outcome,
      reason: entry.reason,
      requestId: entry.requestId,
      latencyMs: 0,
    });
  } catch (cause) {
    log.error({ action: entry.action, err: cause }, "controlPlaneAudit.failed");
  }
}
