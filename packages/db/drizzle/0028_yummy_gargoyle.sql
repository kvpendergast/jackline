CREATE TYPE "public"."tool_approval_status" AS ENUM('pending', 'approved', 'declined', 'consumed', 'expired');--> statement-breakpoint
CREATE TABLE "mcp_request_state_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_request_state_nonces_nonce_unique" UNIQUE("nonce")
);
--> statement-breakpoint
CREATE TABLE "tool_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "tool_approval_status" DEFAULT 'pending' NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"jackline_tool_name" text NOT NULL,
	"upstream_tool_name" text NOT NULL,
	"args_digest" text NOT NULL,
	"message" text NOT NULL,
	"requested_schema" jsonb NOT NULL,
	"input_request_key" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"nonce" "bytea" NOT NULL,
	"key_version" integer NOT NULL,
	"decision" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "mcp_request_state_nonces" ADD CONSTRAINT "mcp_request_state_nonces_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "public"."tools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_request_state_nonces_expires_idx" ON "mcp_request_state_nonces" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tool_approvals_user_status_idx" ON "tool_approvals" USING btree ("user_id","tenant_id","status");--> statement-breakpoint
CREATE INDEX "tool_approvals_lookup_idx" ON "tool_approvals" USING btree ("tenant_id","user_id","connection_id","tool_id","args_digest","status");