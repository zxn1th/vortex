import { requireOperator } from "@backend/vortex/api-auth";
import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { storeEngineeringMemory } from "@backend/vortex/memory-engine";
import { crawlPublicPages } from "@backend/vortex/web-research";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const requestSchema = z.object({ url: z.string().trim().url().max(2_000), max_pages: z.number().int().min(1).max(5).optional() }).strict();

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) return Response.json({ error: "Provide an HTTP or HTTPS URL and a page limit from 1 to 5." }, { status: 400 });

  try {
    const result = await crawlPublicPages(parsed.data.url, parsed.data.max_pages ?? 3);
    let memoriesStored = 0;
    for (const page of result.pages) {
      try {
        const stored = await storeEngineeringMemory({
          kind: "web-research",
          content: `Source: ${page.url}\nTitle: ${page.title}\n${page.text}`,
          metadata: { url: page.url, title: page.title },
        });
        if (stored) memoriesStored += 1;
      } catch {
        // Research remains available when PostgreSQL memory is not configured or migrated yet.
      }
    }
    await appendAuditEvent({
      category: "tool.web-research.completed",
      message: `Bounded public web research read ${result.pages.length} page(s) and recorded ${memoriesStored} memory item(s).`,
      payload: { startUrl: result.startUrl, pageLimit: result.pageLimit, pages: result.pages.map((page) => page.url), errors: result.errors, memoriesStored },
    });
    return Response.json({ ...result, memoriesStored }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Web research could not be completed.";
    await appendAuditEvent({ category: "tool.web-research.failed", message, payload: { startUrl: parsed.data.url } }).catch(() => undefined);
    return Response.json({ error: message }, { status: 422 });
  }
}
