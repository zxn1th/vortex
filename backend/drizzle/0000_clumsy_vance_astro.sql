CREATE TABLE "audit_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" uuid,
	"category" varchar(64) NOT NULL,
	"message" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"session_id" varchar(255) NOT NULL,
	"title" varchar(255) NOT NULL,
	"language" varchar(64) DEFAULT 'typescript' NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"file_path" varchar(512),
	"is_active" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "engineering_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"kind" varchar(40) NOT NULL,
	"content" text NOT NULL,
	"embedding" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "engineering_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"objective" text NOT NULL,
	"mode" varchar(24) NOT NULL,
	"autonomy_level" varchar(24) NOT NULL,
	"status" varchar(32) DEFAULT 'planned' NOT NULL,
	"current_stage" varchar(24) DEFAULT 'THINK' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"current_department" varchar(64) DEFAULT 'engineering-core' NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"technical_plan" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"acceptance_criteria" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"modified_files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"test_evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quality_scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"risks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"clarification_request" jsonb,
	"approval_required" boolean DEFAULT false NOT NULL,
	"staged_patches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snapshot_id" varchar(64),
	"human_approved_at" timestamp with time zone,
	"blockers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "execution_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"artifact_id" uuid,
	"session_id" varchar(255) NOT NULL,
	"command" text NOT NULL,
	"stdout" text DEFAULT '' NOT NULL,
	"stderr" text DEFAULT '' NOT NULL,
	"exit_code" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"timed_out" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) DEFAULT 'vortex-operator' NOT NULL,
	"email" varchar(255),
	"role" varchar(32) DEFAULT 'operator' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_run_id_engineering_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."engineering_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_artifacts" ADD CONSTRAINT "code_artifacts_run_id_engineering_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."engineering_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_memories" ADD CONSTRAINT "engineering_memories_run_id_engineering_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."engineering_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_logs" ADD CONSTRAINT "execution_logs_run_id_engineering_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."engineering_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_logs" ADD CONSTRAINT "execution_logs_artifact_id_code_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."code_artifacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_created_at_idx" ON "audit_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_events_run_id_idx" ON "audit_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "code_artifacts_run_id_idx" ON "code_artifacts" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "code_artifacts_session_id_idx" ON "code_artifacts" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "code_artifacts_updated_at_idx" ON "code_artifacts" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "engineering_memories_run_id_idx" ON "engineering_memories" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "engineering_memories_created_at_idx" ON "engineering_memories" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "engineering_runs_created_at_idx" ON "engineering_runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "engineering_runs_status_updated_idx" ON "engineering_runs" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "execution_logs_run_id_idx" ON "execution_logs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "execution_logs_artifact_id_idx" ON "execution_logs" USING btree ("artifact_id");--> statement-breakpoint
CREATE INDEX "execution_logs_session_id_idx" ON "execution_logs" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "execution_logs_created_at_idx" ON "execution_logs" USING btree ("created_at");