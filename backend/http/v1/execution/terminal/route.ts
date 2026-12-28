import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { getEngineeringRun } from "@backend/vortex/engineering-orchestrator";
import { redactSensitiveText } from "@backend/vortex/security";
import { runSandboxedCommand } from "@backend/vortex/tool-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const requestSchema = z.object({
  run_id: z.string().uuid(),
  command: z.string().trim().min(1).max(2_000),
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
  if (!parsed.success) return Response.json({ error: "Terminal access requires a run, command, and explicit approved: true." }, { status: 400 });
  const run = await getEngineeringRun(parsed.data.run_id);
  if (!run) return Response.json({ error: "Engineering run not found." }, { status: 404 });
  if (run.status === "delivered" || run.clarificationRequest) {
    return Response.json({ error: "This run is closed or awaiting clarification." }, { status: 409 });
  }

  const result = await runSandboxedCommand(parsed.data.command);
  await appendAuditEvent({
    runId: run.id,
    category: result.ok ? "sandbox.terminal-completed" : "sandbox.terminal-failed",
    message: result.ok ? "Approved command completed inside the isolated, network-disabled Docker sandbox." : "Approved sandbox command failed or the sandbox is unavailable.",
    payload: {
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      stdout: redactSensitiveText(result.stdout).slice(0, 4_000),
      stderr: redactSensitiveText(result.stderr).slice(0, 4_000),
    },
  });
  return Response.json({
    ok: result.ok,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    timedOut: result.timedOut,
    stdout: redactSensitiveText(result.stdout),
    stderr: redactSensitiveText(result.stderr),
  }, { status: result.ok ? 200 : 422, headers: { "Cache-Control": "no-store" } });
}
