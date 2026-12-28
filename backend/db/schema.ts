import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const engineeringRuns = pgTable(
  "engineering_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    objective: text("objective").notNull(),
    mode: varchar("mode", { length: 24 }).notNull(),
    autonomyLevel: varchar("autonomy_level", { length: 24 }).notNull(),
    status: varchar("status", { length: 32 }).notNull().default("planned"),
    currentStage: varchar("current_stage", { length: 24 }).notNull().default("THINK"),
    progress: integer("progress").notNull().default(0),
    currentDepartment: varchar("current_department", { length: 64 })
      .notNull()
      .default("engineering-core"),
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    technicalPlan: jsonb("technical_plan")
      .$type<Array<{ id: string; title: string; detail: string; status: string }>>()
      .notNull()
      .default([]),
    acceptanceCriteria: jsonb("acceptance_criteria").$type<string[]>().notNull().default([]),
    modifiedFiles: jsonb("modified_files").$type<string[]>().notNull().default([]),
    testEvidence: jsonb("test_evidence")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    qualityScores: jsonb("quality_scores")
      .$type<Record<string, number | null>>()
      .notNull()
      .default({}),
    risks: jsonb("risks").$type<string[]>().notNull().default([]),
    clarificationRequest: jsonb("clarification_request").$type<{
      question: string;
      reason: string;
      requiresExplicitApproval: boolean;
    } | null>(),
    approvalRequired: boolean("approval_required").notNull().default(false),
    stagedPatches: jsonb("staged_patches")
      .$type<Array<{ filePath: string; operation: "modify" | "create" | "delete"; searchBlock?: string; replaceBlock: string; rationale: string }>>()
      .notNull()
      .default([]),
    snapshotId: varchar("snapshot_id", { length: 64 }),
    humanApprovedAt: timestamp("human_approved_at", { withTimezone: true }),
    blockers: jsonb("blockers").$type<Array<{ item: number; reason: string }>>().notNull().default([]),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("engineering_runs_created_at_idx").on(table.createdAt),
    index("engineering_runs_status_updated_idx").on(table.status, table.updatedAt),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: serial("id").primaryKey(),
    runId: uuid("run_id").references(() => engineeringRuns.id, { onDelete: "set null" }),
    category: varchar("category", { length: 64 }).notNull(),
    message: text("message").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_events_created_at_idx").on(table.createdAt),
    index("audit_events_run_id_idx").on(table.runId),
  ],
);

export const engineeringMemories = pgTable(
  "engineering_memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").references(() => engineeringRuns.id, { onDelete: "set null" }),
    kind: varchar("kind", { length: 40 }).notNull(),
    content: text("content").notNull(),
    embedding: jsonb("embedding").$type<number[]>().notNull().default([]),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("engineering_memories_run_id_idx").on(table.runId),
    index("engineering_memories_created_at_idx").on(table.createdAt),
  ],
);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull().default("vortex-operator"),
  email: varchar("email", { length: 255 }).unique(),
  role: varchar("role", { length: 32 }).notNull().default("operator"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const codeArtifacts = pgTable("code_artifacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").references(() => engineeringRuns.id, { onDelete: "cascade" }),
  sessionId: varchar("session_id", { length: 255 }).notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  language: varchar("language", { length: 64 }).notNull().default("typescript"),
  content: text("content").notNull().default(""),
  filePath: varchar("file_path", { length: 512 }),
  isActive: boolean("is_active").notNull().default(false),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("code_artifacts_run_id_idx").on(table.runId),
  index("code_artifacts_session_id_idx").on(table.sessionId),
  index("code_artifacts_updated_at_idx").on(table.updatedAt),
]);

export const executionLogs = pgTable("execution_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").references(() => engineeringRuns.id, { onDelete: "cascade" }),
  artifactId: uuid("artifact_id").references(() => codeArtifacts.id, { onDelete: "set null" }),
  sessionId: varchar("session_id", { length: 255 }).notNull(),
  command: text("command").notNull(),
  stdout: text("stdout").notNull().default(""),
  stderr: text("stderr").notNull().default(""),
  exitCode: integer("exit_code").notNull().default(0),
  durationMs: integer("duration_ms").notNull().default(0),
  timedOut: boolean("timed_out").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("execution_logs_run_id_idx").on(table.runId),
  index("execution_logs_artifact_id_idx").on(table.artifactId),
  index("execution_logs_session_id_idx").on(table.sessionId),
  index("execution_logs_created_at_idx").on(table.createdAt),
]);
