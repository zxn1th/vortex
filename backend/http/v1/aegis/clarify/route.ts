import { requireOperator } from "@backend/vortex/api-auth";
import { db } from "@backend/db";
import { engineeringRuns } from "@backend/db/schema";
import { clarificationInputSchema } from "@backend/vortex/contracts";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { readRunRevision, runRevision } from "@backend/vortex/run-revision";
import { and, eq } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = clarificationInputSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid clarification payload.", details: parsed.error.issues.map((issue) => issue.message) },
      { status: 400 },
    );
  }

  const row = await readRunRevision(parsed.data.run_id);
  if (!row) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  const { run, revision } = row;
  if (!run.clarificationRequest) {
    return Response.json({ error: "This run has no open clarification request." }, { status: 409 });
  }
  const expected = and(eq(engineeringRuns.id, run.id), eq(runRevision, revision));
  const changed = () => Response.json({ error: "The clarification or run changed. Reload the current run." }, { status: 409 });

  if (run.approvalRequired) {
    if (parsed.data.approved !== true) {
      return Response.json(
        { error: "This critical gate requires explicit approved: true. No operation was executed." },
        { status: 409 },
      );
    }
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(engineeringRuns)
        .set({ status: "approval_recorded", approvalRequired: false, clarificationRequest: null, updatedAt: new Date() })
        .where(expected).returning({ id: engineeringRuns.id });
      if (!row) return false;
      await appendAuditEvent({
        runId: run.id,
        category: "critical.approval-recorded",
        message: "Human authorization recorded for the critical plan. A staged patch batch still needs separate approval before apply.",
        payload: { approved: true, operationExecuted: false },
      }, tx);
      return true;
    });
    if (!updated) return changed();
    return Response.json({ ok: true, status: "approval_recorded", operationExecuted: false });
  }

  const response = parsed.data.response?.trim();
  if (!response) {
    return Response.json({ error: "Provide a clarification response before continuing." }, { status: 400 });
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(engineeringRuns).set({
      status: "clarified_plan_ready", currentStage: "PLAN", progress: 32, clarificationRequest: null, updatedAt: new Date(),
    }).where(expected).returning({ id: engineeringRuns.id });
    if (!row) return false;
    await appendAuditEvent({
      runId: run.id,
      category: "clarification.received",
      message: "A clarification response was received and the plan is ready for review.",
      payload: { response, executionResumed: false },
    }, tx);
    return true;
  });
  if (!updated) return changed();
  return Response.json({ ok: true, status: "clarified_plan_ready", executionResumed: false });
}
