import { sql } from "drizzle-orm";
import { db } from "@backend/db";
import { appendAuditEvent, getModelUsageTotals, listRecentAuditEvents } from "./audit-engine";
import { DEPARTMENTS } from "./departments";
import { listEngineeringRuns } from "./engineering-orchestrator";
import { getOllamaStatus } from "./ollama-adapter";
import { getConfiguredModelStatus } from "./model-provider";
import { inspectProject } from "./project-intelligence";
import { checklistForRun, QUALITY_GATES, releaseReadiness } from "./quality-engine";

export async function getDashboardSnapshot() {
  const [project, runs, events, ollama, modelProvider, database, modelUsage] = await Promise.all([
    inspectProject(),
    listEngineeringRuns(20),
    listRecentAuditEvents(18),
    getOllamaStatus(750),
    getConfiguredModelStatus(750),
    db.execute(sql`select 1`),
    getModelUsageTotals(),
  ]);
  void database;

  const latestRun = runs[0] ?? null;
  const checklist = checklistForRun(latestRun);
  const readiness = releaseReadiness(checklist);
  const scores = latestRun?.qualityScores ?? {};
  const qualityGates = QUALITY_GATES.map((gate) => {
    const score = typeof scores[gate.key] === "number" ? scores[gate.key] : null;
    return {
      ...gate,
      score,
      status: score === null ? "pending" : score >= 70 ? "passed" : "failed",
    };
  });
  const testEvidence = runs.flatMap((run) => run.testEvidence ?? []);
  const successfulChecks = testEvidence.filter(
    (item) => typeof item.exitCode === "number" && item.exitCode === 0,
  ).length;
  const lastModelEvent = events.find((event) => event.category === "console.assistant");
  const generatedTokens = Number(lastModelEvent?.payload.tokensGenerated ?? 0);
  const durationNs = Number(lastModelEvent?.payload.totalDurationNs ?? 0);
  const modelTokensPerSecond =
    generatedTokens > 0 && durationNs > 0
      ? Math.round((generatedTokens / (durationNs / 1_000_000_000)) * 10) / 10
      : null;
  const memory = process.memoryUsage();
  const memoryPercent = memory.heapTotal > 0 ? Math.round((memory.heapUsed / memory.heapTotal) * 100) : null;
  const activeStatus = new Set([
    "awaiting_approval",
    "plan_ready",
    "verification_recorded",
    "verification_failed",
    "blocked",
    "clarified_plan_ready",
    "approval_recorded",
    "plan_approved",
    "patches_staged",
    "patches_applied",
    "rolled_back",
  ]);
  const appliedPatchEvents = events.filter((event) => event.category === "execution.applied").length;
  const runsWithSnapshots = runs.filter((run) => run.snapshotId).length;
  const departments = DEPARTMENTS.map((department) => ({
    ...department,
    state:
      latestRun && activeStatus.has(latestRun.status) &&
      (latestRun.currentDepartment === department.id || department.id === "engineering-core")
        ? latestRun.status === "blocked"
          ? "queued"
          : "active"
        : "ready",
  }));

  return {
    ok: true,
    service: "VORTEX Engineering Core",
    updatedAt: new Date().toISOString(),
    project,
    runs,
    latestRun,
    events,
    departments,
    qualityGates,
    checklist,
    readiness,
    integrations: {
      database: "connected",
      treeSitter: project.parserAvailable ? "ready" : "unavailable",
      ollama,
      modelProvider,
      githubSearch: "available-on-demand",
    },
    metrics: {
      filesIndexed: project.filesIndexed,
      sourceFiles: project.sourceFiles,
      testsPassed: successfulChecks,
      checksRecorded: testEvidence.length,
      contextUtilizationPercent: memoryPercent,
      modelTokensPerSecond,
      modelUsage: {
        calls: modelUsage.calls,
        promptTokens: modelUsage.promptTokens,
        completionTokens: modelUsage.completionTokens,
        totalTokens: modelUsage.promptTokens + modelUsage.completionTokens,
      },
      activeRuns: runs.filter((run) => activeStatus.has(run.status)).length,
      totalRuns: runs.length,
      deliveredRuns: runs.filter((run) => run.status === "delivered").length,
      filesModified: runs.reduce((total, run) => total + run.modifiedFiles.length, 0),
      activeSnapshots: runsWithSnapshots,
      recentApplyEvents: appliedPatchEvents,
    },
  };
}

export async function recordDashboardRefresh() {
  await appendAuditEvent({
    category: "dashboard.refresh",
    message: "Command center refreshed project, database, and run telemetry.",
    payload: { observedAt: new Date().toISOString() },
  });
}
