import { requireOperator } from "@backend/vortex/api-auth";
import { and, eq } from "drizzle-orm";
import { db } from "@backend/db";
import { engineeringRuns } from "@backend/db/schema";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { deliverSchema } from "@backend/vortex/contracts";
import { buildAegisReport } from "@backend/vortex/delivery-engine";
import { checklistForRun, currentRunEvidence, qualityScoresForEvidence, releaseReadiness } from "@backend/vortex/quality-engine";
import { rememberDeliveredRun } from "@backend/vortex/memory-engine";
import { readRunRevision, runRevision } from "@backend/vortex/run-revision";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DELIVER gate: a run becomes `delivered` only when every checklist item is evidenced as passed
 * or explicitly documented as a blocker. Nothing is inferred from the plan alone.
 */
export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = deliverSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Delivery requires run_id, requirements_satisfied, and optional documented blockers." }, { status: 400 });
  }

  const row = await readRunRevision(parsed.data.run_id);
  if (!row) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  const { run, revision } = row;
  if (run.status === "delivered") return Response.json({ error: "Run is already delivered." }, { status: 409 });
  if (run.clarificationRequest) return Response.json({ error: "Open clarification blocks delivery." }, { status: 409 });

  const requirementsEvidence = {
    kind: "requirements-review",
    exitCode: parsed.data.requirements_satisfied ? 0 : 1,
    detail: parsed.data.requirements_satisfied
      ? "Human reviewer confirmed the acceptance criteria are satisfied."
      : "Human reviewer reported the acceptance criteria are not satisfied.",
    acceptanceCriteria: run.acceptanceCriteria,
    observedAt: new Date().toISOString(),
  };
  const evidence = [...run.testEvidence, requirementsEvidence];
  const candidate = { ...run, testEvidence: evidence, blockers: parsed.data.blockers };
  const checklist = checklistForRun(candidate);
  const readiness = releaseReadiness(checklist);
  const unresolved = checklist.filter((item) => item.status === "pending" || item.status === "failed");

  if (!readiness.deliverable) {
    await appendAuditEvent({
      runId: run.id,
      category: "delivery.blocked",
      message: `Delivery refused: ${unresolved.length} checklist item(s) lack passing evidence or a documented blocker.`,
      payload: { unresolved: unresolved.map((item) => ({ id: item.id, label: item.label, status: item.status })) },
    });
    return Response.json(
      { error: "Release checklist is not satisfied.", unresolved, checklist, readiness },
      { status: 409 },
    );
  }

  const risks = Array.from(new Set([...run.risks, ...parsed.data.blockers.map((blocker) => `Checklist item ${blocker.item} documented as blocker: ${blocker.reason}`)]));
  const [updated] = await db
    .update(engineeringRuns)
    .set({
      status: "delivered",
      currentStage: "DELIVER",
      progress: 100,
      testEvidence: evidence,
      qualityScores: qualityScoresForEvidence([...currentRunEvidence(run), requirementsEvidence]),
      blockers: parsed.data.blockers,
      risks,
      deliveredAt: new Date(),
      technicalPlan: run.technicalPlan.map((item) => ({ ...item, status: item.status === "blocked" ? "blocked" : "complete" })),
      updatedAt: new Date(),
    })
    .where(and(eq(engineeringRuns.id, run.id), eq(runRevision, revision)))
    .returning();
  if (!updated) return Response.json({ error: "The run changed during delivery review. Reload it before retrying." }, { status: 409 });
  await appendAuditEvent({
    runId: run.id,
    category: "delivery.completed",
    message: `Run delivered with ${readiness.passed}/10 checklist items evidenced and ${readiness.blocked} documented blocker(s).`,
    payload: { readiness, blockers: parsed.data.blockers },
  });
  try {
    const memory = await rememberDeliveredRun(updated as typeof run);
    await appendAuditEvent({
      runId: run.id,
      category: memory ? "memory.stored" : "memory.embedding-unavailable",
      message: memory ? "A redacted delivery summary was added to persistent engineering memory." : "The delivery completed, but no memory summary was stored.",
      payload: { memoryId: memory?.id ?? null, embedded: memory?.embedded ?? false },
    });
  } catch {
    await appendAuditEvent({
      runId: run.id,
      category: "memory.store-failed",
      message: "The delivery completed, but persistent engineering memory could not be updated.",
      payload: {},
    }).catch(() => undefined);
  }
  return Response.json({ ok: true, status: "delivered", checklist, readiness, report: buildAegisReport(updated as typeof run) });
}
