import { OPERATOR_ACTOR_ID, requireOperator } from "@backend/vortex/api-auth";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { rollbackSchema } from "@backend/vortex/contracts";
import { ExecutionBoundaryError } from "@backend/vortex/execution-engine";
import { PatchWorkflowError, rollbackPatchRevision } from "@backend/vortex/patch-workflow";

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
  const parsed = rollbackSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Rollback requires a run ID and a reason." }, { status: 400 });
  }

  const { run_id, reason } = parsed.data;
  try {
    return Response.json(await rollbackPatchRevision(run_id, reason, OPERATOR_ACTOR_ID));
  } catch (error) {
    if (error instanceof PatchWorkflowError) return Response.json({ error: error.message }, { status: error.status });
    const message = error instanceof ExecutionBoundaryError ? error.message : "Rollback failed.";
    await appendAuditEvent({ runId: run_id, category: "execution.rollback-failed", message }).catch(() => undefined);
    return Response.json({ error: message }, { status: error instanceof ExecutionBoundaryError ? 422 : 500 });
  }
}
