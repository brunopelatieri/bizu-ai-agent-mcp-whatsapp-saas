ALTER TABLE "audit_log" ADD COLUMN "via" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "via_id" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_via_check" CHECK ("audit_log"."via" in ('mcp', 'assistant', 'agent'));--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_via_pair_check" CHECK (("audit_log"."via" is null) = ("audit_log"."via_id" is null));