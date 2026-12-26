CREATE TABLE "agent_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"agent_id" uuid,
	"agent_key" text,
	"agent_name" text NOT NULL,
	"agent_version_id" uuid,
	"definition_hash" text NOT NULL,
	"examples_hash" text,
	"parent_run_id" uuid,
	"root_run_id" uuid NOT NULL,
	"depth" integer DEFAULT 0 NOT NULL,
	"mode" text NOT NULL,
	"dry_run" boolean NOT NULL,
	"attended" boolean NOT NULL,
	"audience" text NOT NULL,
	"user_id" uuid,
	"trigger_id" uuid,
	"thread_id" uuid,
	"eval_run_id" uuid,
	"subject_type" text,
	"subject_id" uuid,
	"model_ref" text NOT NULL,
	"overrides" jsonb,
	"status" text NOT NULL,
	"outcome_code" text,
	"input" text,
	"output" text,
	"state" jsonb,
	"continue_count" integer DEFAULT 0 NOT NULL,
	"steps" integer DEFAULT 0 NOT NULL,
	"tool_calls" integer DEFAULT 0 NOT NULL,
	"writes" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint,
	"cancel_requested_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"content_pruned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "agent_run_mode_known" CHECK ("agent_run"."mode" in ('playground', 'chat', 'action', 'trigger', 'eval')),
	CONSTRAINT "agent_run_status_known" CHECK ("agent_run"."status" in ('queued', 'running', 'waiting_decision', 'succeeded', 'failed', 'cancelled', 'timeout', 'budget', 'interrupted', 'expired', 'handed_off')),
	CONSTRAINT "agent_run_audience_known" CHECK ("agent_run"."audience" in ('internal', 'external')),
	CONSTRAINT "agent_run_subject_pair" CHECK (("agent_run"."subject_type" is null) = ("agent_run"."subject_id" is null)),
	CONSTRAINT "agent_run_eval_simulated" CHECK ("agent_run"."mode" <> 'eval' or "agent_run"."dry_run"),
	CONSTRAINT "agent_run_chat_without_content" CHECK ("agent_run"."mode" <> 'chat' or ("agent_run"."input" is null and "agent_run"."output" is null)),
	CONSTRAINT "agent_run_counts_not_negative" CHECK ("agent_run"."steps" >= 0 and "agent_run"."tool_calls" >= 0 and "agent_run"."writes" >= 0 and "agent_run"."input_tokens" >= 0 and "agent_run"."output_tokens" >= 0 and "agent_run"."depth" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agent_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_run_step" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"tool_name" text,
	"tool_category" text,
	"tool_call_id" uuid,
	"confirmation_id" uuid,
	"approval_id" uuid,
	"child_run_id" uuid,
	"status" text NOT NULL,
	"error_code" text,
	"duration_ms" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_micro_usd" bigint,
	"content" jsonb,
	"pending_args" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_step_kind_known" CHECK ("agent_run_step"."kind" in ('model', 'tool', 'subagent', 'decision', 'delivery')),
	CONSTRAINT "agent_run_step_status_known" CHECK ("agent_run_step"."status" in ('ok', 'refused', 'error', 'simulated', 'pending', 'unknown')),
	CONSTRAINT "agent_run_step_seq_positive" CHECK ("agent_run_step"."seq" > 0)
);
--> statement-breakpoint
ALTER TABLE "agent_run_step" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_purpose_known";--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_step" ADD CONSTRAINT "agent_run_step_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_step" ADD CONSTRAINT "agent_run_step_same_tenant_fk" FOREIGN KEY ("run_id","tenant_id") REFERENCES "public"."agent_run"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_run_tenant_created_idx" ON "agent_run" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_run_tenant_agent_idx" ON "agent_run" USING btree ("tenant_id","agent_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_run_root_idx" ON "agent_run" USING btree ("root_run_id");--> statement-breakpoint
CREATE INDEX "agent_run_tenant_user_idx" ON "agent_run" USING btree ("tenant_id","user_id","status");--> statement-breakpoint
CREATE INDEX "agent_run_subject_idx" ON "agent_run" USING btree ("tenant_id","subject_type","subject_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_run_created_idx" ON "agent_run" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "agent_run_user_idx" ON "agent_run" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_run_agent_idx" ON "agent_run" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_run_step_seq_idx" ON "agent_run_step" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "agent_run_step_tenant_idx" ON "agent_run_step" USING btree ("tenant_id");--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_purpose_known" CHECK ("ai_usage"."purpose" in ('chat', 'embedding', 'agent', 'playground', 'eval'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_run" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_run_step" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- =====================================================================================
-- Daqui para baixo é SQL à mão: o que o Drizzle Kit não gera. Ao regenerar esta migration,
-- copie este bloco para o fim do arquivo novo.
-- =====================================================================================

-- Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "agent_run" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_run_step" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_run", "agent_run_step" TO bizu_app;
