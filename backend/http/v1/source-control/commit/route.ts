import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { getEngineeringRun } from "@backend/vortex/engineering-orchestrator";
import { createBranchAndCommitRun } from "@backend/vortex/source-control-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const requestSchema = z.object({
  run_id: z.string().uuid(),
  branch: z.string().trim().min(1).max(80),
  message: z.string().trim().min(8).max(180),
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
  if (!parsed.success) return Response.json({ error: "Commit requires a run, branch, message, and explicit approved: true." }, { status: 400 });
  const run = await getEngineeringRun(parsed.data.run_id);
  if (!run) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  try {
    const result = await createBranchAndCommitRun(run, parsed.data.branch, parsed.data.message);
    await appendAuditEvent({
      runId: run.id,
      category: "source-control.committed",
      message: `Approved commit ${result.commit.slice(0, 12)} created on ${result.branch}.`,
      payload: { branch: result.branch, commit: result.commit, files: result.files },
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Source control operation failed.";
    await appendAuditEvent({ runId: run.id, category: "source-control.failed", message, payload: { branch: parsed.data.branch } }).catch(() => undefined);
    return Response.json({ error: message }, { status: 422 });
  }
}
