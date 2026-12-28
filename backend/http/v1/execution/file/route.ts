import { requireOperator } from "@backend/vortex/api-auth";
import { ExecutionBoundaryError, readWorkspaceFile } from "@backend/vortex/execution-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const relativePath = new URL(request.url).searchParams.get("path") ?? "";
  try {
    const file = await readWorkspaceFile(relativePath);
    return Response.json(file, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "File could not be read.";
    return Response.json({ error: message }, { status: error instanceof ExecutionBoundaryError ? 400 : 500 });
  }
}
