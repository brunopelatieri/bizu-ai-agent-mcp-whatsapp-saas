CREATE TABLE "ai_model" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"label" text NOT NULL,
	"kind" text DEFAULT 'chat' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"capabilities" json DEFAULT '[]'::json NOT NULL,
	"context_tokens" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"input_usd_per_mtok" numeric(12, 6),
	"output_usd_per_mtok" numeric(12, 6),
	"cache_read_usd_per_mtok" numeric(12, 6),
	"cache_write_usd_per_mtok" numeric(12, 6),
	"fallback_model_id" uuid,
	"portal_allowed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_model_kind_known" CHECK ("ai_model"."kind" in ('chat')),
	CONSTRAINT "ai_model_fallback_not_self" CHECK ("ai_model"."fallback_model_id" is null or "ai_model"."fallback_model_id" <> "ai_model"."id"),
	CONSTRAINT "ai_model_tokens_positive" CHECK ("ai_model"."context_tokens" > 0 and "ai_model"."max_output_tokens" > 0),
	CONSTRAINT "ai_model_prices_not_negative" CHECK (coalesce("ai_model"."input_usd_per_mtok", 0) >= 0 and coalesce("ai_model"."output_usd_per_mtok", 0) >= 0 and coalesce("ai_model"."cache_read_usd_per_mtok", 0) >= 0 and coalesce("ai_model"."cache_write_usd_per_mtok", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_model" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"user_id" uuid,
	"portal_user_id" uuid,
	"customer_id" uuid,
	"purpose" text NOT NULL,
	"surface" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"thread_id" uuid,
	"run_id" uuid,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"key_origin" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"reasoning_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint,
	"cost_source" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"tool_calls" integer DEFAULT 0 NOT NULL,
	"outcome" text DEFAULT 'running' NOT NULL,
	"error_code" text,
	"duration_ms" integer,
	"first_token_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_single_actor" CHECK ("ai_usage"."user_id" is null or ("ai_usage"."portal_user_id" is null and "ai_usage"."customer_id" is null)),
	CONSTRAINT "ai_usage_purpose_known" CHECK ("ai_usage"."purpose" in ('chat')),
	CONSTRAINT "ai_usage_surface_known" CHECK ("ai_usage"."surface" in ('app', 'admin', 'portal')),
	CONSTRAINT "ai_usage_kind_known" CHECK ("ai_usage"."kind" in ('message', 'continue')),
	CONSTRAINT "ai_usage_key_origin_known" CHECK ("ai_usage"."key_origin" in ('platform', 'tenant')),
	CONSTRAINT "ai_usage_outcome_known" CHECK ("ai_usage"."outcome" in ('running', 'ok', 'stopped', 'error', 'timeout')),
	CONSTRAINT "ai_usage_platform_cost_known" CHECK ("ai_usage"."key_origin" <> 'platform' or "ai_usage"."cost_micro_usd" is not null)
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_usage_month" (
	"tenant_id" uuid NOT NULL,
	"period" text NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"portal_messages" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_month_tenant_id_period_pk" PRIMARY KEY("tenant_id","period"),
	CONSTRAINT "ai_usage_month_period_format" CHECK ("ai_usage_month"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "ai_usage_month_not_negative" CHECK ("ai_usage_month"."messages" >= 0 and "ai_usage_month"."portal_messages" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_usage_month" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_model" ADD CONSTRAINT "ai_model_fallback_model_id_ai_model_id_fk" FOREIGN KEY ("fallback_model_id") REFERENCES "public"."ai_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_portal_user_id_portal_user_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."portal_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_month" ADD CONSTRAINT "ai_usage_month_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_model_provider_model_idx" ON "ai_model" USING btree ("provider","model_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_model_default_idx" ON "ai_model" USING btree ("is_default") WHERE "ai_model"."is_default";--> statement-breakpoint
CREATE INDEX "ai_usage_tenant_created_idx" ON "ai_usage" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_created_idx" ON "ai_usage" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_customer_created_idx" ON "ai_usage" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE POLICY "platform_only" ON "ai_model" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or current_setting('app.platform_scope', true) = 'on') WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or current_setting('app.platform_scope', true) = 'on');--> statement-breakpoint
CREATE POLICY "scope_isolation" ON "ai_usage" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on')) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid or (tenant_id is null and current_setting('app.platform_scope', true) = 'on'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ai_usage_month" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- O que o Drizzle Kit não gera. Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "ai_model" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage_month" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "ai_model", "ai_usage", "ai_usage_month" TO bizu_app;
