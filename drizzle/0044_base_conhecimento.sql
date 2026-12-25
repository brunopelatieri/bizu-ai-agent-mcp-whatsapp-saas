-- Escrito à mão, e vem primeiro: sem a extensão, o `CREATE TABLE` falharia sem dizer o porquê.
-- `CREATE EXTENSION` pede superusuário e por isso não mora em migration (docker/postgres/init.sql).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    RAISE EXCEPTION 'Falta a extensão "vector" (pgvector) neste banco. Como superusuário, rode CREATE EXTENSION vector; neste banco e no template1. A imagem de docker/postgres/ já traz o pgvector; o passo para um volume que já existe está em docs/context/atualizar-template.md.';
  END IF;
END
$$;--> statement-breakpoint
CREATE TABLE "knowledge_base" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"audience" text DEFAULT 'internal' NOT NULL,
	"embedding_model_ref" text NOT NULL,
	"embedding_next_model_ref" text,
	"status" text DEFAULT 'ready' NOT NULL,
	"documents" integer DEFAULT 0 NOT NULL,
	"chunks" integer DEFAULT 0 NOT NULL,
	"chars" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_base_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "knowledge_base_name_length" CHECK (char_length("knowledge_base"."name") between 1 and 80),
	CONSTRAINT "knowledge_base_description_length" CHECK (char_length("knowledge_base"."description") <= 1000),
	CONSTRAINT "knowledge_base_audience_known" CHECK ("knowledge_base"."audience" in ('internal', 'external')),
	CONSTRAINT "knowledge_base_status_known" CHECK ("knowledge_base"."status" in ('ready', 'reindexing')),
	CONSTRAINT "knowledge_base_counters_not_negative" CHECK ("knowledge_base"."documents" >= 0 and "knowledge_base"."chunks" >= 0 and "knowledge_base"."chars" >= 0)
);
--> statement-breakpoint
ALTER TABLE "knowledge_base" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "knowledge_chunk" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"base_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"content" text NOT NULL,
	"embedding" vector(1536) NOT NULL,
	"model_ref" text NOT NULL,
	"embedding_next" vector(1536),
	"tokens" integer DEFAULT 0 NOT NULL,
	"meta" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_chunk" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "knowledge_document" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"base_id" uuid NOT NULL,
	"source" text NOT NULL,
	"file_id" uuid,
	"source_text" text,
	"title" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"content_hash" text,
	"chars" integer DEFAULT 0 NOT NULL,
	"chunks" integer DEFAULT 0 NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"pii_flags" text[] DEFAULT '{}' NOT NULL,
	"pii_confirmed_at" timestamp with time zone,
	"pii_confirmed_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"attempted_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	CONSTRAINT "knowledge_document_tenant_base_id_key" UNIQUE("tenant_id","base_id","id"),
	CONSTRAINT "knowledge_document_title_length" CHECK (char_length("knowledge_document"."title") between 1 and 200),
	CONSTRAINT "knowledge_document_source_known" CHECK ("knowledge_document"."source" in ('file', 'text')),
	CONSTRAINT "knowledge_document_status_known" CHECK ("knowledge_document"."status" in ('pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "knowledge_document_error_known" CHECK ("knowledge_document"."error_code" is null or "knowledge_document"."error_code" in ('NO_TEXT', 'TOO_LONG', 'UNSUPPORTED', 'BASE_FULL', 'DUPLICATE', 'EMBEDDING_FAILED', 'EXTRACT_FAILED'))
);
--> statement-breakpoint
ALTER TABLE "knowledge_document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_model" DROP CONSTRAINT "ai_model_kind_known";--> statement-breakpoint
ALTER TABLE "ai_model" DROP CONSTRAINT "ai_model_tokens_positive";--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_purpose_known";--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_surface_known";--> statement-breakpoint
ALTER TABLE "ai_model" ADD COLUMN "dimensions" integer;--> statement-breakpoint
ALTER TABLE "knowledge_base" ADD CONSTRAINT "knowledge_base_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_base" ADD CONSTRAINT "knowledge_base_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunk" ADD CONSTRAINT "knowledge_chunk_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunk" ADD CONSTRAINT "knowledge_chunk_document_fk" FOREIGN KEY ("tenant_id","base_id","document_id") REFERENCES "public"."knowledge_document"("tenant_id","base_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document" ADD CONSTRAINT "knowledge_document_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document" ADD CONSTRAINT "knowledge_document_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document" ADD CONSTRAINT "knowledge_document_pii_confirmed_by_user_id_fk" FOREIGN KEY ("pii_confirmed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document" ADD CONSTRAINT "knowledge_document_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document" ADD CONSTRAINT "knowledge_document_base_fk" FOREIGN KEY ("tenant_id","base_id") REFERENCES "public"."knowledge_base"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_base_tenant_name_idx" ON "knowledge_base" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_chunk_document_seq_idx" ON "knowledge_chunk" USING btree ("document_id","seq");--> statement-breakpoint
CREATE INDEX "knowledge_chunk_tenant_base_idx" ON "knowledge_chunk" USING btree ("tenant_id","base_id");--> statement-breakpoint
CREATE INDEX "knowledge_document_base_created_idx" ON "knowledge_document" USING btree ("tenant_id","base_id","created_at");--> statement-breakpoint
CREATE INDEX "knowledge_document_file_idx" ON "knowledge_document" USING btree ("file_id");--> statement-breakpoint
ALTER TABLE "ai_model" ADD CONSTRAINT "ai_model_dimensions_by_kind" CHECK (("ai_model"."kind" = 'embedding' and "ai_model"."dimensions" is not null and "ai_model"."dimensions" > 0) or ("ai_model"."kind" <> 'embedding' and "ai_model"."dimensions" is null));--> statement-breakpoint
ALTER TABLE "ai_model" ADD CONSTRAINT "ai_model_embedding_not_chat" CHECK ("ai_model"."kind" <> 'embedding' or (not "ai_model"."is_default" and not "ai_model"."portal_allowed" and "ai_model"."fallback_model_id" is null));--> statement-breakpoint
ALTER TABLE "ai_model" ADD CONSTRAINT "ai_model_kind_known" CHECK ("ai_model"."kind" in ('chat', 'embedding'));--> statement-breakpoint
ALTER TABLE "ai_model" ADD CONSTRAINT "ai_model_tokens_positive" CHECK ("ai_model"."context_tokens" > 0 and ("ai_model"."max_output_tokens" > 0 or ("ai_model"."kind" = 'embedding' and "ai_model"."max_output_tokens" = 0)));--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_purpose_known" CHECK ("ai_usage"."purpose" in ('chat', 'embedding'));--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_surface_known" CHECK ("ai_usage"."surface" in ('app', 'admin', 'portal', 'job'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "knowledge_base" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "knowledge_chunk" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "knowledge_document" AS PERMISSIVE FOR ALL TO "bizu_app", "bizu_owner" USING (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (current_setting('app.bypass_tenant', true) = 'on' or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- O que o Drizzle Kit não gera. Sem FORCE, o dono da tabela (bizu_owner) ignoraria o RLS.
ALTER TABLE "knowledge_base" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_document" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_chunk" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- O vetor na própria linha, sem TOAST: a busca leva metade do tempo (medido na KB0). Só
-- `embedding`: com `embedding_next` também em PLAIN, a linha não caberia na página.
ALTER TABLE "knowledge_chunk" ALTER COLUMN "embedding" SET STORAGE PLAIN;--> statement-breakpoint

-- `ALTER DEFAULT PRIVILEGES` do init.sql já cobre o bizu_app. Explícito aqui para o
-- Postgres em que o papel foi criado à mão, sem esse trecho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "knowledge_base", "knowledge_document", "knowledge_chunk" TO bizu_app;
