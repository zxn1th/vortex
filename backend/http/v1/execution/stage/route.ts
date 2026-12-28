import { z } from "zod";
import { OPERATOR_ACTOR_ID, requireOperator } from "@backend/vortex/api-auth";
import { stagePatchesSchema } from "@backend/vortex/contracts";
import { PatchWorkflowError, readPatchRevision, stagePatchRevision } from "@backend/vortex/patch-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const result = z.string().uuid().safeParse(new URL(request.url).searchParams.get("run_id"));
  if (!result.success) return Response.json({ error: "Provide a run ID." }, { status: 400 });
  try {
    return Response.json(await readPatchRevision(result.data), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PatchWorkflowError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "Could not read the staged revision." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = stagePatchesSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid patch batch.", details: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) },
      { status: 400 },
    );
  }
  try {
    return Response.json(await stagePatchRevision(parsed.data.run_id, parsed.data.patches, OPERATOR_ACTOR_ID));
  } catch (error) {
    if (error instanceof PatchWorkflowError) {
      return Response.json({ error: error.message, previews: error.previews }, { status: error.status });
    }
    return Response.json({ error: "Could not stage the patch batch." }, { status: 503 });
  }
}
