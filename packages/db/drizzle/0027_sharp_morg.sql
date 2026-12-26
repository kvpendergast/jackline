ALTER TABLE "oauth_states" ADD COLUMN "expected_issuer" text;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD COLUMN "iss_parameter_supported" boolean DEFAULT false NOT NULL;