import { requireOperator } from "@backend/vortex/api-auth";
import { inspectProject } from "@backend/vortex/project-intelligence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  try {
    const refresh = new URL(request.url).searchParams.get("refresh") === "1";
    return Response.json({ project: await inspectProject({ refresh }) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Repository intelligence could not scan this workspace." }, { status: 503 });
  }
}
