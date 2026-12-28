import { OPERATOR_ACTOR_ID, requireOperator } from "@backend/vortex/api-auth";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { applyPatchesSchema } from "@backend/vortex/contracts";
import { ExecutionBoundaryError } from "@backend/vortex/execution-engine";
import { applyPatchRevision, PatchWorkflowError } from "@backend/vortex/patch-workflow";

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
  const parsed = applyPatchesSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Apply requires a run ID, reviewed revision ID and digest, and explicit confirm: true." }, { status: 400 });
  }

  const { run_id, revision_id, revision_digest } = parsed.data;
  try {
    return Response.json(await applyPatchRevision(run_id, { id: revision_id, digest: revision_digest }, OPERATOR_ACTOR_ID));
  } catch (error) {
    if (error instanceof PatchWorkflowError && error.status < 500) return Response.json({ error: error.message }, { status: error.status });
    const message = error instanceof ExecutionBoundaryError || error instanceof PatchWorkflowError
      ? error.message : "Patches could not be applied.";
    await appendAuditEvent({ runId: run_id, category: "execution.apply-failed", message }).catch(() => undefined);
    return Response.json({ error: message }, { status: error instanceof ExecutionBoundaryError ? 422 : 500 });
  }
}
