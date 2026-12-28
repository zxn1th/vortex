import { z } from "zod";
import { db } from "../db";
import { executionLogs } from "../db/schema";
import { redactSensitiveText } from "./security";
import { runSandboxedCommand } from "./tool-runtime";

export const legacyExecutionInput = z.object({
  command: z.string().trim().min(1).max(2_000),
  session_id: z.string().min(1).max(255),
  artifact_id: z.string().uuid().optional().nullable(),
  approved: z.literal(true),
});

export async function runLegacyExecution(input: z.infer<typeof legacyExecutionInput>) {
  const result = await runSandboxedCommand(input.command);
  // Keep execution evidence without retaining caller-supplied code or process output.
  await db.insert(executionLogs).values({
    artifactId: input.artifact_id ?? null,
    sessionId: redactSensitiveText(input.session_id),
    command: "Operator-approved Docker command",
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    timedOut: result.timedOut,
  }).catch(() => undefined);
  return {
    ok: result.ok,
    exitCode: result.exitCode,
    stdout: redactSensitiveText(result.stdout),
    stderr: redactSensitiveText(result.stderr),
    durationMs: result.durationMs,
    timedOut: result.timedOut,
  };
}
