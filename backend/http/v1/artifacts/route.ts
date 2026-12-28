import { requireOperator } from "@backend/vortex/api-auth";
import { z } from "zod";
import { db } from "@backend/db";
import { codeArtifacts } from "@backend/db/schema";
import { eq, desc } from "drizzle-orm";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  sessionId: z.string().min(1),
});

const bodySchema = z.object({
  sessionId: z.string().min(1),
  title: z.string().trim().min(1).max(255),
  language: z.string().trim().min(1).max(64).default("typescript"),
  content: z.string().default(""),
  filePath: z.string().trim().max(512).optional().nullable(),
});

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const parsed = querySchema.safeParse({ sessionId: url.searchParams.get("sessionId") });
  if (!parsed.success) {
    return Response.json({ error: "sessionId is required." }, { status: 400 });
  }

  try {
    const rows = await db
      .select()
      .from(codeArtifacts)
      .where(eq(codeArtifacts.sessionId, parsed.data.sessionId))
      .orderBy(desc(codeArtifacts.updatedAt));
    return Response.json({ artifacts: rows }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not fetch artifacts." }, { status: 503 });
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

  const parsed = bodySchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Invalid artifact payload.", details: parsed.error.issues.map((i) => i.message) }, { status: 400 });
  }

  try {
    const now = new Date().toISOString();
    const insertPayload = {
      sessionId: parsed.data.sessionId,
      title: parsed.data.title,
      language: parsed.data.language,
      content: parsed.data.content,
      filePath: parsed.data.filePath ?? null,
      isActive: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    const [row] = await db
      .insert(codeArtifacts)
      .values(insertPayload as never)
      .returning();
    return Response.json({ artifact: row }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not create artifact." }, { status: 503 });
  }
}
