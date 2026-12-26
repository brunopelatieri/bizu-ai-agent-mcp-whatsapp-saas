CREATE TABLE "tool_approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"via" text NOT NULL,
	"via_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"state_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"outcome_code" text,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_approval_via_known" CHECK ("tool_approval"."via" in ('mcp', 'assistant', 'agent')),
	CONSTRAINT "tool_approval_status_known" CHECK ("tool_approval"."status" in ('pending', 'executing', 'executed', 'failed', 'refused', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "tool_approval" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tool_approval" ADD CONSTRAINT "tool_approval_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_approval" ADD CONSTRAINT "tool_approval_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tool_approval_pending_unique" ON "tool_approval" USING btree ("via_id","tool","target_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "tool_approval_person_idx" ON "tool_approval" USING btree ("tenant_id","user_id","status");--> statement-breakpoint
CREATE INDEX "tool_approval_expires_idx" ON "tool_approval" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tool_approval_user_idx" ON "tool_approval" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tool_approval" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- =====================================================================================
-- Daqui para baixo é SQL à mão: o que o Drizzle Kit não gera. Ao regenerar esta migration,
-- copie este bloco para o fim do arquivo novo.
-- =====================================================================================

-- Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "tool_approval" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "tool_approval" TO bizu_app;
