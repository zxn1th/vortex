import { z } from "zod";
import { operatorSessionCookie } from "@backend/vortex/api-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const sessionInput = z.object({ token: z.string().min(1).max(4096) }).strict();

export async function POST(request: Request) {
  const parsed = sessionInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "An operator token is required." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  return operatorSessionCookie(request, parsed.data.token);
}

export function DELETE(request: Request) {
  return operatorSessionCookie(request, null);
}
