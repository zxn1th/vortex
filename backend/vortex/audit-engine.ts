import { asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { auditEvents } from "../db/schema";
import { redactSensitiveText, redactSensitiveValue } from "./security";

export type AuditEntry = {
  runId?: string | null;
  category: string;
  message: string;
  payload?: Record<string, unknown>;
};

const modelUsageCounterKeys = ["promptTokens", "completionTokens"] as const;

/** Audit writes are append-only: no update or delete API is exposed. */
export async function appendAuditEvent(entry: AuditEntry, writer: Pick<typeof db, "insert"> = db) {
  const payload = redactSensitiveValue(entry.payload ?? {}) as Record<string, unknown>;
  if (entry.category === "model.usage") {
    for (const key of modelUsageCounterKeys) {
      const count = entry.payload?.[key];
      // Only these named numeric measurements may survive generic credential redaction.
      if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) payload[key] = count;
    }
  }
  const [event] = await writer
    .insert(auditEvents)
    .values({
      runId: entry.runId ?? null,
      category: entry.category.slice(0, 64),
      message: redactSensitiveText(entry.message).slice(0, 4_000),
      payload,
    })
    .returning();
  return event;
}

export async function listRecentAuditEvents(limit = 18) {
  return db
    .select()
    .from(auditEvents)
    .orderBy(desc(auditEvents.id))
    .limit(Math.max(1, Math.min(limit, 100)));
}

function sumModelUsageCounter(key: typeof modelUsageCounterKeys[number]) {
  const value = sql`(${auditEvents.payload}->>${key})`;
  // CASE guards the cast even when PostgreSQL reorders query predicates.
  return sql<string>`coalesce(sum(case
    when ${value} ~ '^[0-9]{1,16}$' then case
      when ${value}::bigint <= ${Number.MAX_SAFE_INTEGER} then ${value}::bigint
    end
  end), 0)::text`;
}

export async function getModelUsageTotals() {
  const [totals] = await db
    .select({
      calls: sql<number>`count(*)::int`,
      promptTokens: sumModelUsageCounter("promptTokens"),
      completionTokens: sumModelUsageCounter("completionTokens"),
    })
    .from(auditEvents)
    .where(eq(auditEvents.category, "model.usage"));
  return normalizeModelUsageTotals(totals);
}

export function normalizeModelUsageTotals(totals: {
  calls?: number | null;
  promptTokens?: string | null;
  completionTokens?: string | null;
} | undefined) {
  return {
    calls: totals?.calls ?? 0,
    promptTokens: Number(totals?.promptTokens ?? 0),
    completionTokens: Number(totals?.completionTokens ?? 0),
  };
}

export async function listAuditEventsAfter(id: number, limit = 50) {
  return db
    .select()
    .from(auditEvents)
    .where(gt(auditEvents.id, Math.max(0, id)))
    .orderBy(asc(auditEvents.id))
    .limit(Math.max(1, Math.min(limit, 100)));
}

export async function listRecentConsoleMessages(limit = 10) {
  const events = await db
    .select()
    .from(auditEvents)
    .where(inArray(auditEvents.category, ["console.user", "console.assistant"]))
    .orderBy(desc(auditEvents.id))
    .limit(Math.max(1, Math.min(limit, 20)));

  return events.reverse().map((event) => ({
    role: event.category === "console.user" ? ("user" as const) : ("assistant" as const),
    content: event.message,
  }));
}

export async function getAuditEventsForRun(runId: string, limit = 100) {
  return db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.runId, runId))
    .orderBy(asc(auditEvents.id))
    .limit(Math.max(1, Math.min(limit, 250)));
}
