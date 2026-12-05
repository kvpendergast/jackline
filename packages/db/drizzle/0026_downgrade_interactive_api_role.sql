-- Narrow interactive clients that inherited the old api_role default
-- (owner / full_admin) to member. Service clients and the memberships of
-- their service users are left unchanged.
--
-- Idempotent: only rows still matching the WHERE clause are updated.
--
-- If an interactive client has a linked service_user membership at owner,
-- that membership is also set to member, unless the same user is the
-- service_user of a service client (that membership is the token's
-- authority and must not be narrowed here).
DO $$
DECLARE
  clients_updated integer;
  memberships_updated integer;
BEGIN
  WITH targets AS (
    SELECT m.id
    FROM memberships m
    JOIN clients c
      ON c.service_user_id = m.user_id
     AND c.tenant_id = m.tenant_id
    WHERE c.kind <> 'service'
      AND c.api_role IN ('owner', 'full_admin')
      AND m.role IN ('owner', 'full_admin')
      AND NOT EXISTS (
        SELECT 1
        FROM clients s
        WHERE s.service_user_id = m.user_id
          AND s.tenant_id = m.tenant_id
          AND s.kind = 'service'
      )
  )
  UPDATE memberships m
  SET role = 'member',
      updated_at = now()
  FROM targets t
  WHERE m.id = t.id;
  GET DIAGNOSTICS memberships_updated = ROW_COUNT;

  UPDATE clients
  SET api_role = 'member',
      api_team = NULL,
      updated_at = now()
  WHERE kind <> 'service'
    AND api_role IN ('owner', 'full_admin');
  GET DIAGNOSTICS clients_updated = ROW_COUNT;

  RAISE NOTICE '0026_downgrade_interactive_api_role: clients_updated=%, memberships_updated=%',
    clients_updated, memberships_updated;
END $$;
