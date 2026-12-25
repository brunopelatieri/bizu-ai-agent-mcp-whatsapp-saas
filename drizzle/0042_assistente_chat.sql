CREATE TABLE "ai_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"tenant_id" uuid,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"parts" json DEFAULT '[]'::json NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'complete' NOT NULL,
	"error_code" text,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_message_role_known" CHECK ("ai_message"."role" in ('user', 'assistant')),
	CONSTRAINT "ai_message_status_known" CHECK ("ai_message"."status" in ('complete', 'streaming', 'stopped', 'error'))
);
--> statement-breakpoint
ALTER TABLE "ai_message" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_notice_acceptance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_hash" text,
	"scope" text NOT NULL,
	"tenant_id" uuid,
	"user_id" uuid,
	"portal_user_id" uuid,
	"version" text NOT NULL,
	CONSTRAINT "ai_notice_acceptance_once" UNIQUE NULLS NOT DISTINCT("scope","tenant_id","user_id","portal_user_id","version"),
	CONSTRAINT "ai_notice_acceptance_owner_matches_scope" CHECK (case "ai_notice_acceptance"."scope"
        when 'tenant' then "ai_notice_acceptance"."tenant_id" is not null and "ai_notice_acceptance"."user_id" is not null and "ai_notice_acceptance"."portal_user_id" is null
        when 'platform' then "ai_notice_acceptance"."tenant_id" is null and "ai_notice_acceptance"."user_id" is not null and "ai_notice_acceptance"."portal_user_id" is null
        when 'portal' then "ai_notice_acceptance"."tenant_id" is not null and "ai_notice_acceptance"."user_id" is null and "ai_notice_acceptance"."portal_user_id" is not null
        else false end)
);
--> statement-breakpoint
ALTER TABLE "ai_notice_acceptance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_tenant_setting" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"terms_version" text,
	"terms_accepted_by" uuid,
	"terms_accepted_at" timestamp with time zone,
	"sets" json DEFAULT '["basico"]'::json NOT NULL,
	"personal_data_enabled" boolean DEFAULT false NOT NULL,
	"write_enabled" boolean DEFAULT false NOT NULL,
	"delete_enabled" boolean DEFAULT false NOT NULL,
	"default_model_id" uuid,
	"model_choice_enabled" boolean DEFAULT true NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"portal_enabled" boolean DEFAULT false NOT NULL,
	"portal_instructions" text DEFAULT '' NOT NULL,
	"portal_model_id" uuid,
	"portal_daily_per_customer" integer DEFAULT 20 NOT NULL,
	"portal_monthly_cap" integer,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_tenant_setting_terms_required" CHECK (not "ai_tenant_setting"."enabled" or ("ai_tenant_setting"."terms_version" is not null and "ai_tenant_setting"."terms_accepted_at" is not null)),
	CONSTRAINT "ai_tenant_setting_instructions_length" CHECK (char_length("ai_tenant_setting"."instructions") <= 2000),
	CONSTRAINT "ai_tenant_setting_portal_limits" CHECK (char_length("ai_tenant_setting"."portal_instructions") <= 4000 and "ai_tenant_setting"."portal_daily_per_customer" between 1 and 200 and coalesce("ai_tenant_setting"."portal_monthly_cap", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_thread" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"tenant_id" uuid,
	"user_id" uuid,
	"portal_user_id" uuid,
	"customer_id" uuid,
	"title" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"model_id" uuid,
	"agent_id" uuid,
	"active_turn_id" uuid,
	"active_turn_at" timestamp with time zone,
	"stop_requested_at" timestamp with time zone,
	"pending_continue" boolean DEFAULT false NOT NULL,
	"continue_count" integer DEFAULT 0 NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_thread_status_known" CHECK ("ai_thread"."status" in ('active', 'archived')),
	CONSTRAINT "ai_thread_owner_matches_scope" CHECK (case "ai_thread"."scope"
        when 'tenant' then "ai_thread"."tenant_id" is not null and "ai_thread"."user_id" is not null and "ai_thread"."portal_user_id" is null and "ai_thread"."customer_id" is null
        when 'platform' then "ai_thread"."tenant_id" is null and "ai_thread"."user_id" is not null and "ai_thread"."portal_user_id" is null and "ai_thread"."customer_id" is null
        when 'portal' then "ai_thread"."tenant_id" is not null and "ai_thread"."user_id" is null and "ai_thread"."portal_user_id" is not null and "ai_thread"."customer_id" is not null
        else false end),
	CONSTRAINT "ai_thread_title_length" CHECK (char_length("ai_thread"."title") <= 80),
	CONSTRAINT "ai_thread_turn_consistent" CHECK (("ai_thread"."active_turn_id" is null) = ("ai_thread"."active_turn_at" is null)),
	CONSTRAINT "ai_thread_counters_not_negative" CHECK ("ai_thread"."continue_count" >= 0 and "ai_thread"."message_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_thread" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_message" ADD CONSTRAINT "ai_message_thread_id_ai_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."ai_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_message" ADD CONSTRAINT "ai_message_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_notice_acceptance" ADD CONSTRAINT "ai_notice_acceptance_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_notice_acceptance" ADD CONSTRAINT "ai_notice_acceptance_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_notice_acceptance" ADD CONSTRAINT "ai_notice_acceptance_portal_user_id_portal_user_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."portal_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" ADD CONSTRAINT "ai_tenant_setting_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" ADD CONSTRAINT "ai_tenant_setting_terms_accepted_by_user_id_fk" FOREIGN KEY ("terms_accepted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" ADD CONSTRAINT "ai_tenant_setting_default_model_id_ai_model_id_fk" FOREIGN KEY ("default_model_id") REFERENCES "public"."ai_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" ADD CONSTRAINT "ai_tenant_setting_portal_model_id_ai_model_id_fk" FOREIGN KEY ("portal_model_id") REFERENCES "public"."ai_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" ADD CONSTRAINT "ai_tenant_setting_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_thread" ADD CONSTRAINT "ai_thread_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_thread" ADD CONSTRAINT "ai_thread_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_thread" ADD CONSTRAINT "ai_thread_portal_user_id_portal_user_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."portal_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_thread" ADD CONSTRAINT "ai_thread_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_thread" ADD CONSTRAINT "ai_thread_model_id_ai_model_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."ai_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_message_thread_seq_idx" ON "ai_message" USING btree ("thread_id","seq");--> statement-breakpoint
CREATE INDEX "ai_thread_owner_idx" ON "ai_thread" USING btree ("tenant_id","user_id","status","last_message_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_thread_customer_idx" ON "ai_thread" USING btree ("tenant_id","customer_id","last_message_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_thread_last_message_idx" ON "ai_thread" USING btree ("last_message_at");--> statement-breakpoint
CREATE INDEX "ai_thread_active_turn_idx" ON "ai_thread" USING btree ("user_id") WHERE "ai_thread"."active_turn_id" is not null;--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "ai_message" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "ai_notice_acceptance" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ai_tenant_setting" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "ai_thread" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint
-- O que o Drizzle Kit não gera. Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "ai_thread" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_message" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_tenant_setting" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_notice_acceptance" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- caso de o banco ter sido criado sem aqueles padrões.
GRANT SELECT, INSERT, UPDATE, DELETE ON "ai_thread", "ai_message", "ai_tenant_setting", "ai_notice_acceptance" TO bizu_app;
