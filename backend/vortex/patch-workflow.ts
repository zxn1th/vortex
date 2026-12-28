import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { engineeringRuns } from "../db/schema";
import { WORKSPACE_ROOT } from "../workspace-root";
import { OPERATOR_ACTOR_ID, MCP_ACTOR_ID } from "./api-auth";
import { appendAuditEvent } from "./audit-engine";
import { canApplyPatches } from "./autonomy-gate";
import {
  applyPatches, ExecutionBoundaryError, inspectPatchBatch, matchesPatchBase, readSnapshotManifest, rollbackSnapshot,
  type FilePatch, type PatchBase, type PatchPreview,
} from "./execution-engine";
import { evidenceStartKey, qualityScoresForEvidence } from "./quality-engine";
import type { EngineeringRunRecord } from "./types";

const metadataKey = "_vortexPatchRevision";
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const reviewSchema = z.object({ id: z.string().uuid(), digest: hashSchema });
const revisionSchema = reviewSchema.extend({
  workspaceId: hashSchema,
  bases: z.array(z.object({ filePath: z.string(), hash: hashSchema.nullable(), mode: z.number().int().min(0).max(0o777).nullable() })).min(1).max(20),
  approval: reviewSchema.extend({ actor: z.literal(OPERATOR_ACTOR_ID), workspaceId: hashSchema }).optional(),
});

type Review = z.infer<typeof reviewSchema>;
type StagedRevision = z.infer<typeof revisionSchema>;
type Actor = typeof OPERATOR_ACTOR_ID | typeof MCP_ACTOR_ID;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class PatchWorkflowError extends Error {
  constructor(message: string, readonly status: number, readonly previews?: PatchPreview[]) {
    super(message);
  }
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function batchDigest(id: string, workspaceId: string, patches: FilePatch[], bases: PatchBase[]) {
  // A tuple representation remains stable if PostgreSQL reorders JSONB object keys.
  return digest(JSON.stringify([id, workspaceId, patches.map((patch, index) => [
    bases[index]?.filePath, patch.operation, patch.searchBlock ?? null, patch.replaceBlock, patch.rationale,
    bases[index]?.hash, bases[index]?.mode,
  ])]));
}

function readRevision(run: EngineeringRunRecord, workspaceId: string, review?: Review): StagedRevision {
  const result = revisionSchema.safeParse(run.input[metadataKey]);
  if (!result.success) throw new PatchWorkflowError("Restage this patch batch to bind it to a reviewed revision.", 409);
  const revision = result.data;
  if (revision.workspaceId !== workspaceId || revision.bases.length !== run.stagedPatches.length ||
      revision.digest !== batchDigest(revision.id, workspaceId, run.stagedPatches, revision.bases) ||
      (review && (review.id !== revision.id || review.digest !== revision.digest))) {
    throw new PatchWorkflowError("The staged revision changed. Review the current patch batch again.", 409);
  }
  return revision;
}

function revisionRef(revision: StagedRevision): Review {
  return { id: revision.id, digest: revision.digest };
}

async function withRun<T>(runId: string, action: (state: {
  tx: Transaction; run: EngineeringRunRecord; root: string; workspaceId: string;
}) => Promise<T>) {
  const root = await realpath(WORKSPACE_ROOT);
  const info = await stat(root, { bigint: true });
  const workspaceId = digest(JSON.stringify([root, String(info.dev), String(info.ino)]));
  return db.transaction(async (tx) => {
    // All REST and MCP patch operations share this lock across runs and app processes using this DB.
    const key = BigInt.asIntN(64, BigInt(`0x${workspaceId.slice(0, 16)}`)).toString();
    await tx.execute(sql`select pg_advisory_xact_lock(${key}::bigint)`);
    const [run] = await tx.select().from(engineeringRuns).where(eq(engineeringRuns.id, runId)).for("update");
    if (!run) throw new PatchWorkflowError("Engineering run not found.", 404);
    return action({ tx, run, root, workspaceId });
  });
}

function requireOpenStage(run: EngineeringRunRecord) {
  if (run.status === "delivered") throw new PatchWorkflowError("Delivered runs are immutable.", 409);
  if (run.clarificationRequest) throw new PatchWorkflowError("Resolve the open clarification before staging patches.", 409);
  if (run.snapshotId) throw new PatchWorkflowError("An applied snapshot exists. Roll it back before staging another batch.", 409);
}

export function stagePatchRevision(runId: string, patches: FilePatch[], actor: Actor) {
  return withRun(runId, async ({ tx, run, root, workspaceId }) => {
    requireOpenStage(run);
    const { previews, bases } = await inspectPatchBatch(patches, root);
    const rejected = previews.filter((preview) => !preview.ok);
    if (rejected.length) {
      await appendAuditEvent({ runId, category: "execution.stage-rejected", message: `${rejected.length} patches rejected at staging.`,
        payload: { actor, rejected: rejected.map(({ filePath, error }) => ({ filePath, error })) } }, tx);
      return new PatchWorkflowError("One or more patches are invalid. Nothing was staged.", 422, previews);
    }

    const id = randomUUID();
    const revision: StagedRevision = { id, digest: batchDigest(id, workspaceId, patches, bases), workspaceId, bases };
    await tx.update(engineeringRuns).set({
      input: { ...run.input, [metadataKey]: revision, [evidenceStartKey]: run.testEvidence.length },
      stagedPatches: patches, status: "patches_staged", currentStage: "EXECUTE", progress: Math.max(run.progress, 45),
      humanApprovedAt: null, qualityScores: qualityScoresForEvidence([]), updatedAt: new Date(),
    }).where(eq(engineeringRuns.id, runId));
    await appendAuditEvent({ runId, category: "execution.staged", message: `${previews.length} patch(es) staged with validated diffs.`,
      payload: { actor, ...revisionRef(revision), workspaceId, files: previews.map(({ filePath, operation, addedLines, removedLines, rationale }) => ({ filePath, operation, added: addedLines, removed: removedLines, rationale })) } }, tx);
    return { ok: true, status: "patches_staged", runId, previews, written: false, revision: revisionRef(revision) };
  }).then((result) => {
    if (result instanceof PatchWorkflowError) throw result;
    return result;
  });
}

async function previewCurrentRevision(run: EngineeringRunRecord, revision: StagedRevision, root: string) {
  const { previews, bases } = await inspectPatchBatch(run.stagedPatches, root);
  if (previews.some((preview) => !preview.ok) || bases.some((base, index) => !matchesPatchBase(base, revision.bases[index]))) {
    throw new PatchWorkflowError("The workspace base changed since staging. Restage and review the patch batch again.", 409);
  }
  return previews;
}

export function readPatchRevision(runId: string) {
  return withRun(runId, async ({ run, root, workspaceId }) => {
    requireOpenStage(run);
    const revision = readRevision(run, workspaceId);
    const previews = await previewCurrentRevision(run, revision, root);
    return { runId, revision: revisionRef(revision), previews };
  });
}

export function approvePatchRevision(runId: string, review: Review, actor: typeof OPERATOR_ACTOR_ID) {
  return withRun(runId, async ({ tx, run, root, workspaceId }) => {
    requireOpenStage(run);
    const revision = readRevision(run, workspaceId, review);
    if (revision.approval) throw new PatchWorkflowError("Human approval is already recorded for this revision.", 409);
    await previewCurrentRevision(run, revision, root);
    const approved: StagedRevision = { ...revision, approval: { ...revisionRef(revision), workspaceId, actor } };
    await tx.update(engineeringRuns).set({
      input: { ...run.input, [metadataKey]: approved }, humanApprovedAt: new Date(), updatedAt: new Date(),
    }).where(eq(engineeringRuns.id, runId));
    await appendAuditEvent({ runId, category: "execution.approval-recorded", message: "Human approved the exact staged patch revision.",
      payload: { actor, workspaceId, ...review, approved: true, executionStarted: false, unlocks: "execution.apply" } }, tx);
    return { ok: true, status: "patches_staged", executionStarted: false, unlocks: "execution.apply", revision: review };
  });
}

export function applyPatchRevision(runId: string, review: Review, actor: Actor) {
  return withRun(runId, async ({ tx, run, root, workspaceId }) => {
    const revision = readRevision(run, workspaceId, review);
    const approved = revision.approval;
    const approvedRevision = approved?.id === revision.id && approved.digest === revision.digest && approved.workspaceId === workspaceId;
    const gate = canApplyPatches(run, approvedRevision);
    if (!gate.allowed) {
      await appendAuditEvent({ runId, category: "execution.apply-denied", message: gate.reason, payload: { actor, ...review } }, tx);
      return new PatchWorkflowError(gate.reason, gate.httpStatus);
    }

    const result = await applyPatches(run.stagedPatches, { root, runId, expectedBases: revision.bases });
    try {
      await tx.update(engineeringRuns).set({
        status: "patches_applied", currentStage: "TEST", progress: Math.max(run.progress, 55), snapshotId: result.snapshotId,
        modifiedFiles: [...new Set([...run.modifiedFiles, ...result.modifiedFiles])],
        input: { ...run.input, [evidenceStartKey]: run.testEvidence.length }, qualityScores: qualityScoresForEvidence([]),
        technicalPlan: run.technicalPlan.map((item) => item.id === "implementation"
          ? { ...item, status: "complete", detail: `${result.modifiedFiles.length} files written under snapshot ${result.snapshotId}. Verification pending.` }
          : item.id === "verification" ? { ...item, status: "active" } : item),
        updatedAt: new Date(),
      }).where(eq(engineeringRuns.id, runId));
      await appendAuditEvent({ runId, category: "execution.applied", message: `${result.modifiedFiles.length} file(s) written under snapshot protection.`,
        payload: { actor, ...review, workspaceId, snapshotId: result.snapshotId, modifiedFiles: result.modifiedFiles, autonomyLevel: run.autonomyLevel } }, tx);
    } catch (error) {
      try {
        await rollbackSnapshot(result.snapshotId, root);
      } catch {
        throw new PatchWorkflowError(`Persistence and rollback failed. Retain snapshot ${result.snapshotId} for recovery.`, 500);
      }
      throw error;
    }
    return { ok: true, status: "patches_applied", ...result };
  }).then((result) => {
    if (result instanceof PatchWorkflowError) throw result;
    return result;
  });
}

export function rollbackPatchRevision(runId: string, reason: string, actor: Actor) {
  return withRun(runId, async ({ tx, run, root, workspaceId }) => {
    if (!run.snapshotId) throw new PatchWorkflowError("This run has no applied snapshot to roll back.", 409);
    if (run.status === "delivered") throw new PatchWorkflowError("Delivered runs cannot be rolled back automatically.", 409);
    if (run.input[metadataKey] !== undefined) readRevision(run, workspaceId);
    const manifest = await readSnapshotManifest(run.snapshotId, root);
    if (manifest.runId !== runId) throw new ExecutionBoundaryError("The rollback snapshot belongs to another run.");
    const result = await rollbackSnapshot(run.snapshotId, root);
    // A retry can observe a filesystem rollback that already finished before the earlier DB write.
    const restored = new Set(manifest.files.map((file) => file.filePath));
    const input: Record<string, unknown> = { ...run.input, [evidenceStartKey]: run.testEvidence.length };
    delete input[metadataKey];
    await tx.update(engineeringRuns).set({
      input, status: "rolled_back", currentStage: "PLAN", progress: 32, snapshotId: null, humanApprovedAt: null,
      modifiedFiles: run.modifiedFiles.filter((file) => !restored.has(file)),
      qualityScores: qualityScoresForEvidence([]),
      technicalPlan: run.technicalPlan.map((item) => item.id === "implementation"
        ? { ...item, status: "queued", detail: `Rolled back snapshot ${run.snapshotId}: ${reason}` }
        : item.id === "verification" ? { ...item, status: "queued" } : item),
      updatedAt: new Date(),
    }).where(eq(engineeringRuns.id, runId));
    await appendAuditEvent({ runId, category: "execution.rolled-back", message: `Snapshot ${run.snapshotId} rolled back.`,
      payload: { actor, ...result, reason } }, tx);
    return { ok: true, status: "rolled_back", ...result };
  });
}
