ALTER TABLE "clients" ALTER COLUMN "api_role" SET DEFAULT 'owner';--> statement-breakpoint
-- RBAC step 5: Owner / Admin / Team Admin / Member.
-- Idempotent: only rows still holding the legacy spellings are touched.
--
-- Owner = the tenant creator, i.e. the oldest human `full_admin` membership
-- per tenant. Every other human `full_admin` becomes `admin`. Service-user
-- memberships and service clients keep their current power (`owner`) so no
-- automation loses access; narrowing them is rollout step 6.
WITH ranked AS (
  SELECT m.id,
         row_number() OVER (
           PARTITION BY m.tenant_id
           ORDER BY m.created_at ASC, m.id ASC
         ) AS rn
  FROM "memberships" m
  JOIN "user" u ON u.id = m.user_id
  WHERE m.role = 'full_admin' AND u.kind <> 'service'
)
UPDATE "memberships" m
SET role = CASE WHEN r.rn = 1 THEN 'owner' ELSE 'admin' END,
    updated_at = now()
FROM ranked r
WHERE m.id = r.id;
--> statement-breakpoint
UPDATE "memberships" SET role = 'owner', updated_at = now() WHERE role = 'full_admin';
--> statement-breakpoint
UPDATE "memberships" SET role = 'team_admin', updated_at = now() WHERE role = 'delegated_admin';
--> statement-breakpoint
UPDATE "invites" SET role = 'admin', updated_at = now() WHERE role = 'full_admin';
--> statement-breakpoint
UPDATE "invites" SET role = 'team_admin', updated_at = now() WHERE role = 'delegated_admin';
--> statement-breakpoint
UPDATE "sso_configs" SET auto_join_role = 'admin', updated_at = now() WHERE auto_join_role = 'full_admin';
--> statement-breakpoint
UPDATE "sso_configs" SET auto_join_role = 'team_admin', updated_at = now() WHERE auto_join_role = 'delegated_admin';
--> statement-breakpoint
UPDATE "clients" SET api_role = 'owner', updated_at = now() WHERE api_role = 'full_admin';
--> statement-breakpoint
UPDATE "clients" SET api_role = 'team_admin', updated_at = now() WHERE api_role = 'delegated_admin';
