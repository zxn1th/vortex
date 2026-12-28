import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { getEngineeringRun } from "@backend/vortex/engineering-orchestrator";
import { publishGitHubRelease } from "@backend/vortex/github-publisher";
import { requireVerifiedCommitForBranch } from "@backend/vortex/source-control-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const requestSchema = z.object({
  run_id: z.string().uuid(),
  tag: z.string().trim().min(1).max(81),
  name: z.string().trim().min(3).max(120),
  notes: z.string().max(12_000),
  target: z.string().trim().min(1).max(80),
  prerelease: z.boolean().default(false),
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
  if (!parsed.success) return Response.json({ error: "Release requires a run, tag, name, target, notes, and explicit approved: true." }, { status: 400 });
  const run = await getEngineeringRun(parsed.data.run_id);
  if (!run) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  try {
    const verified = await requireVerifiedCommitForBranch(run, parsed.data.target);
    const result = await publishGitHubRelease({
      tag: parsed.data.tag,
      name: parsed.data.name,
      notes: parsed.data.notes,
      target: verified.branch,
      prerelease: parsed.data.prerelease,
      expectedCommit: verified.commit,
    });
    await appendAuditEvent({
      runId: run.id,
      category: "release.published",
      message: `Approved GitHub release ${result.tag} was published.`,
      payload: result,
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Release could not be published.";
    await appendAuditEvent({ runId: run.id, category: "release.failed", message, payload: { tag: parsed.data.tag } }).catch(() => undefined);
    return Response.json({ error: message }, { status: 422 });
  }
}
