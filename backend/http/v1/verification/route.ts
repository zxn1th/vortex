import { requireOperator } from "@backend/vortex/api-auth";
import { z } from "zod";
import { VerificationConflict, verifyWorkspace } from "@backend/vortex/verification-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const verificationSchema = z.object({ run_id: z.string().uuid().optional() }).strict();

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = verificationSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Invalid verification request." }, { status: 400 });
  }
  try {
    const result = await verifyWorkspace(parsed.data.run_id);
    return Response.json(result, { status: result.ok ? 200 : 422, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Verification could not be completed.";
    return Response.json({ error: message }, { status: error instanceof VerificationConflict ? 409 : message === "Engineering run not found." ? 404 : 503 });
  }
}
