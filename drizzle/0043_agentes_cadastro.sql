CREATE TABLE "agent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"active_version_id" uuid,
	"draft" jsonb NOT NULL,
	"draft_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"draft_updated_by" uuid,
	"draft_base_version" integer,
	"template_agent_id" uuid,
	"template_version" integer,
	"autonomous_tools" text[] DEFAULT '{}'::text[] NOT NULL,
	"auto_reply_allowed" boolean DEFAULT false NOT NULL,
	"autonomy_updated_at" timestamp with time zone,
	"autonomy_updated_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "agent_status_known" CHECK ("agent"."status" in ('draft', 'published', 'archived')),
	CONSTRAINT "agent_slug_format" CHECK ("agent"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
--> statement-breakpoint
ALTER TABLE "agent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_tenant_setting" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"tool_sets" text[] DEFAULT '{basico}'::text[] NOT NULL,
	"write_enabled" boolean DEFAULT false NOT NULL,
	"delete_enabled" boolean DEFAULT false NOT NULL,
	"personal_data_enabled" boolean DEFAULT false NOT NULL,
	"automation_enabled" boolean DEFAULT false NOT NULL,
	"auto_reply_enabled" boolean DEFAULT false NOT NULL,
	"monthly_budget_micro_usd" bigint,
	"code_agents" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"terms_version" text,
	"terms_accepted_by" uuid,
	"terms_accepted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "agent_tenant_setting_budget_not_negative" CHECK ("agent_tenant_setting"."monthly_budget_micro_usd" is null or "agent_tenant_setting"."monthly_budget_micro_usd" >= 0),
	CONSTRAINT "agent_tenant_setting_enabled_needs_terms" CHECK (not "agent_tenant_setting"."enabled" or ("agent_tenant_setting"."terms_version" is not null and "agent_tenant_setting"."terms_accepted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "agent_tenant_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_usage_month" (
	"tenant_id" uuid NOT NULL,
	"period" text NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"replies" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_usage_month_tenant_id_period_pk" PRIMARY KEY("tenant_id","period"),
	CONSTRAINT "agent_usage_month_period_format" CHECK ("agent_usage_month"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "agent_usage_month_not_negative" CHECK ("agent_usage_month"."runs" >= 0 and "agent_usage_month"."replies" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agent_usage_month" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"tenant_id" uuid,
	"number" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"definition_hash" text NOT NULL,
	"reach" text[] DEFAULT '{}'::text[] NOT NULL,
	"change_note" text,
	"changed_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_version_number_positive" CHECK ("agent_version"."number" > 0)
);
--> statement-breakpoint
ALTER TABLE "agent_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_active_version_id_agent_version_id_fk" FOREIGN KEY ("active_version_id") REFERENCES "public"."agent_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_draft_updated_by_user_id_fk" FOREIGN KEY ("draft_updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_autonomy_updated_by_user_id_fk" FOREIGN KEY ("autonomy_updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tenant_setting" ADD CONSTRAINT "agent_tenant_setting_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tenant_setting" ADD CONSTRAINT "agent_tenant_setting_terms_accepted_by_user_id_fk" FOREIGN KEY ("terms_accepted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tenant_setting" ADD CONSTRAINT "agent_tenant_setting_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_usage_month" ADD CONSTRAINT "agent_usage_month_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_published_by_user_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_same_tenant_fk" FOREIGN KEY ("agent_id","tenant_id") REFERENCES "public"."agent"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tenant_slug_idx" ON "agent" USING btree ("tenant_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_platform_slug_idx" ON "agent" USING btree ("slug") WHERE "agent"."tenant_id" is null;--> statement-breakpoint
CREATE INDEX "agent_tenant_status_idx" ON "agent" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_version_number_idx" ON "agent_version" USING btree ("agent_id","number");--> statement-breakpoint
CREATE INDEX "agent_version_tenant_idx" ON "agent_version" USING btree ("tenant_id");--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "agent" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_tenant_setting" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_usage_month" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "agent_version" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint

-- O que o Drizzle Kit não gera. Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "agent" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_version" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_tenant_setting" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_usage_month" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Versão publicada é imutável. A única mudança aceita é a anonimização de quem publicou
-- (`published_by` virar nulo: exclusão da conta pela LGPD ou `ON DELETE SET NULL`).
CREATE OR REPLACE FUNCTION agent_version_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'published_by') IS DISTINCT FROM (to_jsonb(OLD) - 'published_by')
     OR (NEW.published_by IS NOT NULL AND NEW.published_by IS DISTINCT FROM OLD.published_by) THEN
    RAISE EXCEPTION 'agent_version é imutável' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER agent_version_immutable BEFORE UPDATE ON "agent_version"
FOR EACH ROW EXECUTE FUNCTION agent_version_immutable();--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent", "agent_version", "agent_tenant_setting", "agent_usage_month" TO bizu_app;
