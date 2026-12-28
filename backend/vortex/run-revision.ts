import { eq, getTableColumns, sql } from "drizzle-orm";
import { db } from "../db";
import { engineeringRuns } from "../db/schema";

// Compare the actual PostgreSQL row version instead of a JavaScript timestamp.
export const runRevision = sql<string>`xmin::text`;

export async function readRunRevision(runId: string) {
  const [row] = await db.select({ run: getTableColumns(engineeringRuns), revision: runRevision })
    .from(engineeringRuns).where(eq(engineeringRuns.id, runId)).limit(1);
  return row;
}
