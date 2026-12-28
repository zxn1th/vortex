import { requireOperator } from "@backend/vortex/api-auth";
import { aegisInboundSchema } from "@backend/vortex/contracts";
import { createEngineeringRun, listEngineeringRuns } from "@backend/vortex/engineering-orchestrator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  try {
    const runs = await listEngineeringRuns(25);
    return Response.json({ runs }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "VORTEX could not retrieve engineering runs." }, { status: 503 });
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

  const parsed = aegisInboundSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid AEGIS delegation payload.",
        details: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      },
      { status: 400 },
    );
  }

  try {
    const result = await createEngineeringRun(parsed.data);
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "VORTEX could not persist this engineering request." }, { status: 503 });
  }
}
