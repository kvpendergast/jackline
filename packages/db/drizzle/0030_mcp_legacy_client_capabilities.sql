CREATE TABLE "mcp_legacy_client_capabilities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"store_key" text NOT NULL,
	"capabilities" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_legacy_client_capabilities_connection_key_unique" UNIQUE("connection_id","store_key")
);
--> statement-breakpoint
ALTER TABLE "mcp_legacy_client_capabilities" ADD CONSTRAINT "mcp_legacy_client_capabilities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_legacy_client_capabilities" ADD CONSTRAINT "mcp_legacy_client_capabilities_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_legacy_client_capabilities_expires_idx" ON "mcp_legacy_client_capabilities" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mcp_legacy_client_capabilities_tenant_connection_idx" ON "mcp_legacy_client_capabilities" USING btree ("tenant_id","connection_id");