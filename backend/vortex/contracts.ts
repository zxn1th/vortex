import { z } from "zod";

export const operationalModeSchema = z.enum([
  "EXISTING",
  "NEW",
  "DEBUG",
  "INFRA",
  "AUDIT",
]);

export const autonomyLevelSchema = z.enum([
  "ASSISTED",
  "AUTONOMOUS",
  "CRITICAL",
]);

export const technicalPlanItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  status: z.enum(["complete", "active", "queued", "blocked"]),
});

export const aegisInboundSchema = z
  .object({
    objective: z.string().trim().min(8, "Provide an objective of at least 8 characters.").max(4000),
    specifications: z.record(z.string(), z.unknown()).default({}),
    constraints: z.array(z.string().trim().min(1).max(500)).max(30).default([]),
    autonomy_level: autonomyLevelSchema.default("ASSISTED"),
    permissions: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
    acceptance_criteria: z.array(z.string().trim().min(1).max(500)).max(25).default([]),
    context_Payload: z.record(z.string(), z.unknown()).default({}),
    mode: operationalModeSchema.optional(),
  })
  .strict();

export const clarificationInputSchema = z
  .object({
    run_id: z.string().uuid(),
    response: z.string().trim().max(2000).optional(),
    approved: z.boolean().optional(),
  })
  .strict();

export const patchReviewFields = {
  revision_id: z.string().uuid(),
  revision_digest: z.string().regex(/^[a-f0-9]{64}$/),
};

export const approvalInputSchema = z
  .object({
    run_id: z.string().uuid(),
    approved: z.literal(true),
    ...patchReviewFields,
  })
  .strict();

export const filePatchSchema = z
  .object({
    filePath: z.string().trim().min(1).max(400),
    operation: z.enum(["modify", "create", "delete"]),
    searchBlock: z.string().max(60_000).optional(),
    replaceBlock: z.string().max(60_000),
    rationale: z.string().trim().min(8).max(1_000),
  })
  .strict();

export const stagePatchesSchema = z
  .object({
    run_id: z.string().uuid(),
    patches: z.array(filePatchSchema).min(1).max(20),
  })
  .strict();

export const applyPatchesSchema = z
  .object({
    run_id: z.string().uuid(),
    confirm: z.literal(true),
    ...patchReviewFields,
  })
  .strict();

export const rollbackSchema = z
  .object({
    run_id: z.string().uuid(),
    reason: z.string().trim().min(4).max(1_000),
  })
  .strict();

export const deliverSchema = z
  .object({
    run_id: z.string().uuid(),
    requirements_satisfied: z.boolean(),
    blockers: z
      .array(z.object({ item: z.number().int().min(1).max(10), reason: z.string().trim().min(4).max(1_000) }).strict())
      .max(10)
      .default([]),
  })
  .strict();

export const consoleInputSchema = z
  .object({
    message: z.string().trim().min(1).max(4000),
    run_id: z.string().uuid().optional(),
  })
  .strict();

export const aegisReportSchema = z.object({
  technical_plan: z.array(technicalPlanItemSchema),
  execution_status: z.string(),
  modified_files: z.array(z.string()),
  test_evidence: z.array(z.record(z.string(), z.unknown())),
  quality_gate_scores: z.record(z.string(), z.number().nullable()),
  risks: z.array(z.string()),
  deliverables: z.array(z.string()),
  remaining_work: z.array(z.string()),
});

export type OperationalMode = z.infer<typeof operationalModeSchema>;
export type AutonomyLevel = z.infer<typeof autonomyLevelSchema>;
export type AegisInbound = z.infer<typeof aegisInboundSchema>;
export type AegisReport = z.infer<typeof aegisReportSchema>;
export type ClarificationInput = z.infer<typeof clarificationInputSchema>;
