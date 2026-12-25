CREATE TABLE "tool_call" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"via" text NOT NULL,
	"via_id" uuid NOT NULL,
	"user_id" uuid,
	"portal_user_id" uuid,
	"tool" text NOT NULL,
	"category" text NOT NULL,
	"outcome" text NOT NULL,
	"code" text,
	"duration_ms" integer NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_call_via_known" CHECK ("tool_call"."via" in ('mcp', 'assistant', 'agent')),
	CONSTRAINT "tool_call_category_known" CHECK ("tool_call"."category" in ('read', 'write', 'configure', 'delete')),
	CONSTRAINT "tool_call_outcome_known" CHECK ("tool_call"."outcome" in ('ok', 'refused', 'error', 'simulated')),
	CONSTRAINT "tool_call_one_person" CHECK ("tool_call"."user_id" is null or "tool_call"."portal_user_id" is null)
);
--> statement-breakpoint
ALTER TABLE "tool_call" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tool_call" ADD CONSTRAINT "tool_call_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_call" ADD CONSTRAINT "tool_call_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_call" ADD CONSTRAINT "tool_call_portal_user_id_portal_user_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."portal_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_call_origin_idx" ON "tool_call" USING btree ("tenant_id","via_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "tool_call_created_idx" ON "tool_call" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "tool_call_user_idx" ON "tool_call" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "tool_call_portal_user_idx" ON "tool_call" USING btree ("portal_user_id");--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "tool_call" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint

-- =====================================================================================
-- Daqui para baixo é SQL à mão: o que o Drizzle Kit não gera. Ao regenerar esta migration,
-- copie este bloco para o fim do arquivo novo.
-- =====================================================================================

-- Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "tool_call" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "tool_call" TO bizu_app;
