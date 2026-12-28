import { requireOperator } from "@backend/vortex/api-auth";
import { getEngineeringRun, listEngineeringRuns } from "@backend/vortex/engineering-orchestrator";
import { buildAegisReport } from "@backend/vortex/delivery-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const runId = url.searchParams.get("run_id");
  try {
    const run = runId ? await getEngineeringRun(runId) : (await listEngineeringRuns(1))[0] ?? null;
    if (!run) return Response.json({ error: "No engineering run is available for reporting." }, { status: 404 });
    return Response.json(
      { run_id: run.id, ...buildAegisReport(run) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "VORTEX could not compile the evidence report." }, { status: 503 });
  }
}
