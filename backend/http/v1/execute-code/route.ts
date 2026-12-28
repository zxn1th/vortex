import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { legacyExecutionInput, runLegacyExecution } from "@backend/vortex/legacy-execution";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function POST(request: Request) {
  const authorization = authorizeOperator(request);
  if (authorization !== "authorized") return operatorAuthorizationError(authorization);
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const parsed = legacyExecutionInput.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Execution requires a command, session_id, and explicit approved: true." }, { status: 400 });
  }

  try {
    return Response.json(await runLegacyExecution(parsed.data), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Execution failed." }, { status: 500 });
  }
}
