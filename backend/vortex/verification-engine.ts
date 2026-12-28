import { and, eq, sql } from "drizzle-orm";
import { db } from "@backend/db";
import { engineeringRuns } from "@backend/db/schema";
import { appendAuditEvent } from "./audit-engine";
import { auditSnapshotIntegrity } from "./execution-engine";
import { currentRunEvidence, qualityScoresForEvidence, type Evidence } from "./quality-engine";
import { readRunRevision, runRevision } from "./run-revision";
import { redactSensitiveText, scanWorkspaceSecurity } from "./security";
import { runSafeAction, type ToolResult } from "./tool-runtime";
import type { EngineeringRunRecord } from "./types";

function toolEvidence(kind: string, result: ToolResult): Evidence {
  return {
    kind,
    command: result.command,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    timedOut: result.timedOut,
    stdout: redactSensitiveText(result.stdout).slice(0, 6_000),
    stderr: redactSensitiveText(result.stderr).slice(0, 6_000),
    observedAt: new Date().toISOString(),
  };
}

async function databaseEvidence(): Promise<Evidence> {
  const startedAt = Date.now();
  try {
    await db.execute(sql`select 1`);
    return { kind: "api-db-integration", exitCode: 0, detail: "drizzle select 1 succeeded", latencyMs: Date.now() - startedAt, observedAt: new Date().toISOString() };
  } catch (error) {
    return { kind: "api-db-integration", exitCode: 1, detail: redactSensitiveText(error instanceof Error ? error.message : "database query failed"), observedAt: new Date().toISOString() };
  }
}

async function deploymentHealthEvidence(): Promise<Evidence> {
  const startedAt = Date.now();
  const port = process.env.PORT ?? "3000";
  const url = `http://127.0.0.1:${port}/api/health`;
  try {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean };
    const ok = response.ok && body.ok === true;
    return { kind: "deployment-health", exitCode: ok ? 0 : 1, url, httpStatus: response.status, latencyMs: Date.now() - startedAt, observedAt: new Date().toISOString() };
  } catch (error) {
    return { kind: "deployment-health", exitCode: 1, url, detail: error instanceof Error ? error.message : "health endpoint unreachable", observedAt: new Date().toISOString() };
  }
}

async function diffReviewEvidence(run: EngineeringRunRecord | null): Promise<Evidence | null> {
  if (!run?.snapshotId) return null;
  try {
    const integrity = await auditSnapshotIntegrity(run.snapshotId);
    const unexpected = integrity.filesTouched.filter((file) => !run.modifiedFiles.includes(file));
    const ok = integrity.ok && unexpected.length === 0;
    return {
      kind: "diff-review",
      exitCode: ok ? 0 : 1,
      snapshotId: run.snapshotId,
      filesTouched: integrity.filesTouched,
      unexpectedFiles: unexpected,
      missingFiles: integrity.missingFiles,
      changedFiles: integrity.changedFiles,
      deletionsPerformed: integrity.deletionsPerformed,
      deletedFiles: integrity.deletedFiles,
      rolledBack: integrity.rolledBack,
      observedAt: new Date().toISOString(),
    };
  } catch (error) {
    return { kind: "diff-review", exitCode: 1, detail: error instanceof Error ? error.message : "snapshot audit failed", observedAt: new Date().toISOString() };
  }
}

function documentationEvidence(run: EngineeringRunRecord | null): Evidence | null {
  if (!run || run.modifiedFiles.length === 0) return null;
  const docs = run.modifiedFiles.filter((file) => /\.(md|mdx)$/i.test(file));
  return {
    kind: "documentation",
    exitCode: docs.length > 0 ? 0 : 1,
    documentationFiles: docs,
    detail: docs.length > 0 ? "Documentation files were part of the applied change set." : "No documentation file changed in this run.",
    observedAt: new Date().toISOString(),
  };
}

export class VerificationConflict extends Error {}

export async function verifyWorkspace(runId?: string) {
  const startedAt = Date.now();
  const row = runId ? await readRunRevision(runId) : null;
  if (runId && !row) throw new Error("Engineering run not found.");
  const run = row?.run;
  if (run?.status === "patches_staged" || run?.status === "delivered" || run?.clarificationRequest) {
    throw new VerificationConflict("This run cannot record verification in its current state.");
  }

  const [typecheck, lint, unitTests, security, database, health, repoStatus] = await Promise.all([
    runSafeAction("typecheck"),
    runSafeAction("lint"),
    runSafeAction("unit-tests"),
    scanWorkspaceSecurity(),
    databaseEvidence(),
    deploymentHealthEvidence(),
    runSafeAction("repo-status"),
  ]);
  const [productionBuild, browserTests] = await Promise.all([
    runSafeAction("production-build"),
    runSafeAction("browser-tests"),
  ]);

  const evidence: Evidence[] = [
    toolEvidence("typecheck", typecheck),
    toolEvidence("lint", lint),
    toolEvidence("unit-tests", unitTests),
    toolEvidence("production-build", productionBuild),
    toolEvidence("user-journeys", browserTests),
    {
      kind: "security-scan",
      exitCode: security.exitCode,
      findingsCount: security.findingsCount,
      findings: security.findings.slice(0, 50),
      filesScanned: security.filesScanned,
      durationMs: security.durationMs,
      observedAt: new Date().toISOString(),
    },
    database,
    health,
  ];
  const diffReview = await diffReviewEvidence(run ?? null);
  if (diffReview) evidence.push(diffReview);
  const documentation = documentationEvidence(run ?? null);
  if (documentation) evidence.push(documentation);

  const allPassed = evidence.every((item) => item.exitCode === 0);
  const failedKinds = evidence.filter((item) => item.exitCode !== 0).map((item) => String(item.kind));

  if (row && run) {
    const nextEvidence = [...run.testEvidence, ...evidence];
    const [updated] = await db
      .update(engineeringRuns)
      .set({
        testEvidence: nextEvidence,
        qualityScores: qualityScoresForEvidence([...currentRunEvidence(run), ...evidence]),
        currentStage: "VERIFY",
        status: allPassed ? "verification_recorded" : "verification_failed",
        progress: allPassed ? Math.max(run.progress, 80) : Math.max(run.progress, 60),
        updatedAt: new Date(),
      })
      .where(and(eq(engineeringRuns.id, run.id), eq(runRevision, row.revision)))
      .returning({ id: engineeringRuns.id });
    if (!updated) throw new VerificationConflict("The run changed while verification was running. Verify its current revision again.");
  }

  for (const item of evidence) {
    await appendAuditEvent({
      runId: runId ?? null,
      category: `verification.${String(item.kind)}`,
      message: `${String(item.kind)} ${item.exitCode === 0 ? "passed" : "FAILED"}${typeof item.durationMs === "number" ? ` in ${item.durationMs} ms` : ""}.`,
      payload: item,
    });
  }
  await appendAuditEvent({
    runId: runId ?? null,
    category: allPassed ? "verification.completed" : "verification.failed",
    message: allPassed
      ? `Independent verification passed ${evidence.length} checks in ${Date.now() - startedAt} ms.`
      : `Independent verification failed: ${failedKinds.join(", ")}. Investigate root cause or roll back the snapshot.`,
    payload: { repoStatus: { exitCode: repoStatus.exitCode, stdout: repoStatus.stdout.slice(0, 2_000) }, failedKinds, durationMs: Date.now() - startedAt },
  });

  return {
    ok: allPassed,
    failedKinds,
    evidence,
    durationMs: Date.now() - startedAt,
    note: "Typecheck, lint, unit tests, production build, and browser journeys run in the configured isolated sandbox. Database query, local health, static security, snapshot integrity, and documentation evidence are recorded separately.",
  };
}

