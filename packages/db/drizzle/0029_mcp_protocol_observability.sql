ALTER TABLE "servers" ADD COLUMN "last_negotiated_protocol_version" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "last_negotiated_protocol_era" text;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_client_protocol_version" text;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_client_protocol_era" text;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "client_protocol_version" text;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "client_protocol_era" text;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "upstream_protocol_version" text;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "upstream_protocol_era" text;