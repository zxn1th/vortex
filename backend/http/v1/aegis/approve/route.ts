import { OPERATOR_ACTOR_ID, requireOperator } from "@backend/vortex/api-auth";
import { approvalInputSchema } from "@backend/vortex/contracts";
import { approvePatchRevision, PatchWorkflowError } from "@backend/vortex/patch-workflow";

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
  const parsed = approvalInputSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Approval requires a run ID, reviewed revision ID and digest, and explicit approved: true." }, { status: 400 });
  }

  const { run_id, revision_id, revision_digest } = parsed.data;
  try {
    return Response.json(await approvePatchRevision(run_id, { id: revision_id, digest: revision_digest }, OPERATOR_ACTOR_ID));
  } catch (error) {
    if (error instanceof PatchWorkflowError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "Could not record the patch approval." }, { status: 503 });
  }
}
