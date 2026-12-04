-- N2: stop minting new clients as owner by accident. The column stays
-- NOT NULL; callers must supply api_role. Existing rows are unchanged.
ALTER TABLE "clients" ALTER COLUMN "api_role" DROP DEFAULT;
