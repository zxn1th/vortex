import { db } from "@backend/db";
import { engineeringRuns } from "@backend/db/schema";
import { desc, eq } from "drizzle-orm";
import type { AegisInbound } from "./contracts";
import { appendAuditEvent } from "./audit-engine";
import { buildTechnicalPlan } from "./architecture-engine";
import { routeEngineeringTask } from "./agent-manager";
import { inspectProject } from "./project-intelligence";
import { assessForClarification, resolveOperationalMode } from "./requirements-engine";
import { qualityScoresForEvidence } from "./quality-engine";
import type { EngineeringRunRecord } from "./types";

const SECRET_KEY_PATTERN = /(secret|password|token|api[_-]?key|credential|authorization|private[_-]?key)/i;
const SECRET_VALUE_PATTERNS = [
  /\b(?:ghp|github_pat|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/gi,
  /((?:api[_-]?key|secret|password|token)\s*[:=]\s*)["']?[^\s"',}]+/gi,
];

function redactText(value: string) {
  return SECRET_VALUE_PATTERNS.reduce((text, pattern, index) => {
    if (index === 3) return text.replace(pattern, "$1[REDACTED]");
    return text.replace(pattern, "[REDACTED]");
  }, value);
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[nested value omitted]";
  if (typeof value === "string") return redactText(value.slice(0, 8_000));
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeValue(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).slice(0, 100).map(([key, item]) => [
        key,
        SECRET_KEY_PATTERN.test(key) ? "[REDACTED]" : sanitizeValue(item, depth + 1),
      ]),
    );
  }
  return value;
}

export async function createEngineeringRun(input: AegisInbound) {
  const mode = resolveOperationalMode(input);
  const sanitizedInput = sanitizeValue(input) as Record<string, unknown>;
  const normalizedInput: AegisInbound = {
    ...input,
    objective: redactText(input.objective),
    specifications: sanitizeValue(input.specifications) as Record<string, unknown>,
    constraints: input.constraints.map(redactText),
    acceptance_criteria: input.acceptance_criteria.map(redactText),
    context_Payload: sanitizeValue(input.context_Payload) as Record<string, unknown>,
    mode,
  };
  const project = await inspectProject();
  const clarification = assessForClarification(normalizedInput);
  const department = routeEngineeringTask(normalizedInput.objective).lead;
  const technicalPlan = buildTechnicalPlan(normalizedInput, project);
  const status = clarification
    ? "blocked"
    : normalizedInput.autonomy_level === "ASSISTED"
      ? "awaiting_approval"
      : "plan_ready";
  const risks = [
    "No files have been modified yet; execution requires staged patches, autonomy-gate clearance, and a rollback snapshot.",
    "No automated verification has run for this objective yet.",
  ];
  if (normalizedInput.acceptance_criteria.length === 0) {
    risks.push("No explicit acceptance criteria were provided; confirm the observable success conditions.");
  }
  if (clarification) risks.unshift(clarification.reason);
  if (project.workingTreeChanges === null) risks.push("Git status could not be read for this workspace.");

  const [run] = await db
    .insert(engineeringRuns)
    .values({
      objective: normalizedInput.objective,
      mode,
      autonomyLevel: normalizedInput.autonomy_level,
      status,
      currentStage: clarification ? "THINK" : "PLAN",
      progress: clarification ? 8 : 32,
      currentDepartment: department.id,
      input: {
        ...sanitizedInput,
        resolved_mode: mode,
        repository_snapshot: {
          rootName: project.rootName,
          filesIndexed: project.filesIndexed,
          astFilesParsed: project.astFilesParsed,
          symbolCount: project.symbolCount,
          dependencyEdges: project.dependencyEdges,
          branch: project.branch,
        },
      },
      technicalPlan,
      acceptanceCriteria: normalizedInput.acceptance_criteria,
      modifiedFiles: [],
      testEvidence: [],
      qualityScores: qualityScoresForEvidence([]),
      risks,
      clarificationRequest: clarification,
      approvalRequired: Boolean(clarification?.requiresExplicitApproval),
      updatedAt: new Date(),
    })
    .returning();

  await appendAuditEvent({
    runId: run.id,
    category: "run.created",
    message: `Objective accepted in ${mode} mode at ${normalizedInput.autonomy_level} autonomy; planning is ${status.replaceAll("_", " ")}.`,
    payload: {
      mode,
      autonomyLevel: normalizedInput.autonomy_level,
      department: department.id,
      status,
      acceptanceCriteriaCount: normalizedInput.acceptance_criteria.length,
    },
  });
  await appendAuditEvent({
    runId: run.id,
    category: "repository.indexed",
    message: `Read-only repository snapshot indexed ${project.filesIndexed} files and parsed ${project.astFilesParsed} source files.`,
    payload: {
      rootName: project.rootName,
      branch: project.branch,
      workingTreeChanges: project.workingTreeChanges,
      filesIndexed: project.filesIndexed,
      astFilesParsed: project.astFilesParsed,
      symbolCount: project.symbolCount,
      dependencyEdges: project.dependencyEdges,
      parserAvailable: project.parserAvailable,
    },
  });
  if (clarification) {
    await appendAuditEvent({
      runId: run.id,
      category: "clarification.requested",
      message: clarification.question,
      payload: {
        reason: clarification.reason,
        requiresExplicitApproval: clarification.requiresExplicitApproval,
      },
    });
  }

  return { run: run as EngineeringRunRecord, project };
}

export async function getEngineeringRun(runId: string) {
  const [run] = await db.select().from(engineeringRuns).where(eq(engineeringRuns.id, runId)).limit(1);
  return (run ?? null) as EngineeringRunRecord | null;
}

export async function listEngineeringRuns(limit = 12) {
  const rows = await db
    .select()
    .from(engineeringRuns)
    .orderBy(desc(engineeringRuns.createdAt))
    .limit(Math.max(1, Math.min(limit, 50)));
  return rows as EngineeringRunRecord[];
}
