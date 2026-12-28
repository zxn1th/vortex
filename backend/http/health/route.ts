import { db } from "@backend/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, service: "vortex", database: "connected" });
  } catch {
    return Response.json({ ok: false, service: "vortex", database: "unavailable" }, { status: 500 });
  }
}
