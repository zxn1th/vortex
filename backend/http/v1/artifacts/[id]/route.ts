import { requireOperator } from "@backend/vortex/api-auth";
import { z } from "zod";
import { db } from "@backend/db";
import { codeArtifacts } from "@backend/db/schema";
import { eq } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = z.object({ id: z.string().uuid() });
const bodySchema = z.object({ content: z.string() });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const parsedParams = paramsSchema.safeParse(await params);
  if (!parsedParams.success) {
    return Response.json({ error: "Invalid artifact id." }, { status: 400 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const parsedBody = bodySchema.safeParse(payload);
  if (!parsedBody.success) {
    return Response.json({ error: "Invalid update payload." }, { status: 400 });
  }

  try {
    const existing = await db.select().from(codeArtifacts).where(eq(codeArtifacts.id, parsedParams.data.id)).limit(1);
    if (!existing[0]) {
      return Response.json({ error: "Artifact not found." }, { status: 404 });
    }

    const [row] = await db
      .update(codeArtifacts)
      .set({
        content: parsedBody.data.content,
        version: (existing[0].version ?? 0) + 1,
        updatedAt: new Date(),
      })
      .where(eq(codeArtifacts.id, parsedParams.data.id))
      .returning();

    return Response.json({ artifact: row }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not update artifact." }, { status: 503 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const parsedParams = paramsSchema.safeParse(await params);
  if (!parsedParams.success) {
    return Response.json({ error: "Invalid artifact id." }, { status: 400 });
  }

  try {
    const [row] = await db.delete(codeArtifacts).where(eq(codeArtifacts.id, parsedParams.data.id)).returning();
    if (!row) {
      return Response.json({ error: "Artifact not found." }, { status: 404 });
    }
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not delete artifact." }, { status: 503 });
  }
}
