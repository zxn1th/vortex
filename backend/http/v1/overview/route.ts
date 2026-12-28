import { requireOperator } from "@backend/vortex/api-auth";
import { getDashboardSnapshot } from "@backend/vortex/dashboard-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  try {
    return Response.json(await getDashboardSnapshot(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json(
      { ok: false, error: "VORTEX could not load its database-backed overview." },
      { status: 503 },
    );
  }
}
