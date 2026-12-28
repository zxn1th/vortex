import { requireOperator } from "@backend/vortex/api-auth";
import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { searchPublicRepositories } from "@backend/vortex/github-harvester";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const searchSchema = z.object({ query: z.string().trim().min(2).max(160), limit: z.number().int().min(1).max(10).optional() }).strict();

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = searchSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Provide a GitHub repository search query of 2–160 characters." }, { status: 400 });
  }

  try {
    const result = await searchPublicRepositories(parsed.data.query, parsed.data.limit);
    await appendAuditEvent({
      category: "tool.github.search",
      message: `Public GitHub repository search completed for ${parsed.data.query}.`,
      payload: { total: result.total, returned: result.repositories.length, rateLimitRemaining: result.rateLimitRemaining },
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "GitHub search is unavailable.";
    return Response.json({ error: message }, { status: 502 });
  }
}
