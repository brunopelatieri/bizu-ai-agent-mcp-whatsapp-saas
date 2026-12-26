CREATE TABLE "agent_example" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"input" text NOT NULL,
	"output" text NOT NULL,
	"source" text NOT NULL,
	"source_run_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"position" integer,
	"pii_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_example_status_known" CHECK ("agent_example"."status" in ('draft', 'approved', 'archived')),
	CONSTRAINT "agent_example_source_known" CHECK ("agent_example"."source" in ('manual', 'playground', 'run', 'import')),
	CONSTRAINT "agent_example_text_size" CHECK (char_length("agent_example"."input") between 1 and 2000 and char_length("agent_example"."output") between 1 and 2000),
	CONSTRAINT "agent_example_approval" CHECK (("agent_example"."status" = 'approved') = ("agent_example"."position" is not null) and ("agent_example"."status" <> 'approved' or "agent_example"."approved_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "agent_example" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_example" ADD CONSTRAINT "agent_example_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_example" ADD CONSTRAINT "agent_example_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_example" ADD CONSTRAINT "agent_example_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_example" ADD CONSTRAINT "agent_example_same_tenant_fk" FOREIGN KEY ("agent_id","tenant_id") REFERENCES "public"."agent"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_example_agent_idx" ON "agent_example" USING btree ("agent_id","status","position");--> statement-breakpoint
CREATE INDEX "agent_example_tenant_idx" ON "agent_example" USING btree ("tenant_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_example" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- =====================================================================================
-- Daqui para baixo é SQL à mão: o que o Drizzle Kit não gera. Ao regenerar esta migration,
-- copie este bloco para o fim do arquivo novo.
-- =====================================================================================

-- Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "agent_example" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_example" TO bizu_app;
