import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { getEngineeringRun } from "@backend/vortex/engineering-orchestrator";
import { dispatchDeploymentWorkflow } from "@backend/vortex/github-publisher";
import { requireVerifiedCommitForBranch } from "@backend/vortex/source-control-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const requestSchema = z.object({
  run_id: z.string().uuid(),
  workflow: z.string().trim().min(1).max(120),
  ref: z.string().trim().min(1).max(80),
  approved: z.literal(true),
}).strict();

export async function POST(request: Request) {
  const authorization = authorizeOperator(request);
  if (authorization !== "authorized") return operatorAuthorizationError(authorization);
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) return Response.json({ error: "Deployment requires a run, workflow, ref, and explicit approved: true." }, { status: 400 });
  const run = await getEngineeringRun(parsed.data.run_id);
  if (!run) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  try {
    const verified = await requireVerifiedCommitForBranch(run, parsed.data.ref);
    const result = await dispatchDeploymentWorkflow(parsed.data.workflow, verified.branch, verified.commit);
    await appendAuditEvent({
      runId: run.id,
      category: "deployment.dispatched",
      message: `Approved GitHub deployment workflow ${result.workflow} was dispatched for ${result.ref}.`,
      payload: result,
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Deployment could not be dispatched.";
    await appendAuditEvent({ runId: run.id, category: "deployment.failed", message, payload: { workflow: parsed.data.workflow, ref: parsed.data.ref } }).catch(() => undefined);
    return Response.json({ error: message }, { status: 422 });
  }
}
