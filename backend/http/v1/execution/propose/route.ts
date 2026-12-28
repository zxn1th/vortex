import { requireOperator } from "@backend/vortex/api-auth";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { getEngineeringRun } from "@backend/vortex/engineering-orchestrator";
import { proposePatchesForRun } from "@backend/vortex/patch-proposal-engine";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const requestSchema = z.object({ run_id: z.string().uuid() }).strict();

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) return Response.json({ error: "Provide a valid run_id." }, { status: 400 });

  const run = await getEngineeringRun(parsed.data.run_id);
  if (!run) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  try {
    const proposal = await proposePatchesForRun(run);
    await appendAuditEvent({
      runId: run.id,
      category: proposal.ok ? "execution.proposal-generated" : "execution.proposal-rejected",
      message: proposal.ok
        ? `A ${proposal.provider} model proposed ${proposal.patches.length} patch(es); nothing was staged or written.`
        : "A model patch proposal failed contract or workspace validation; nothing was staged or written.",
      payload: { provider: proposal.provider, model: proposal.model, patchCount: proposal.patches.length, errors: proposal.errors },
    });
    return Response.json(proposal, { status: proposal.ok ? 200 : 422, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Patch proposal could not be generated.";
    await appendAuditEvent({ runId: run.id, category: "execution.proposal-unavailable", message, payload: {} }).catch(() => undefined);
    return Response.json({ error: message }, { status: 503 });
  }
}
