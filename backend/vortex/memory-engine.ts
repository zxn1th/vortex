import { desc, eq } from "drizzle-orm";
import { db } from "../db";
import { engineeringMemories } from "../db/schema";
import { redactSensitiveValue } from "./security";
import { generateEmbedding } from "./model-provider";

const MAX_MEMORY_LENGTH = 8_000;
const MAX_CANDIDATES = 500;

function normalizedText(value: unknown) {
  const cleaned = String(redactSensitiveValue(value) ?? "").trim().slice(0, MAX_MEMORY_LENGTH);
  return cleaned.length >= 8 ? cleaned : "";
}

function cosineSimilarity(left: number[], right: number[]) {
  if (left.length === 0 || left.length !== right.length) return null;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] * left[index];
    rightMagnitude += right[index] * right[index];
  }
  if (leftMagnitude === 0 || rightMagnitude === 0) return null;
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

function lexicalScore(query: string, content: string) {
  const terms = [...new Set(query.toLowerCase().match(/[a-z0-9_./-]{3,}/g) ?? [])];
  if (terms.length === 0) return 0;
  const text = content.toLowerCase();
  return terms.reduce((score, term) => score + (text.includes(term) ? 1 : 0), 0) / terms.length;
}

export async function storeEngineeringMemory(input: {
  runId?: string | null;
  kind: string;
  content: string;
  metadata?: Record<string, unknown>;
}) {
  const content = normalizedText(input.content);
  if (!content) return null;
  const embedding = await generateEmbedding(content).catch(() => null);
  const [memory] = await db
    .insert(engineeringMemories)
    .values({
      runId: input.runId ?? null,
      kind: input.kind.slice(0, 40),
      content,
      embedding: embedding ?? [],
      metadata: (redactSensitiveValue(input.metadata ?? {}) as Record<string, unknown>) ?? {},
    })
    .returning({ id: engineeringMemories.id, createdAt: engineeringMemories.createdAt });
  return { ...memory, embedded: Boolean(embedding?.length) };
}

export async function searchEngineeringMemory(query: string, limit = 5, { lexicalOnly = false } = {}) {
  const normalizedQuery = normalizedText(query);
  if (!normalizedQuery) return [];
  const queryEmbedding = lexicalOnly ? null : await generateEmbedding(normalizedQuery).catch(() => null);
  const candidates = await db
    .select()
    .from(engineeringMemories)
    .orderBy(desc(engineeringMemories.createdAt))
    .limit(MAX_CANDIDATES);

  return candidates
    .map((memory) => {
      const semantic = queryEmbedding ? cosineSimilarity(queryEmbedding, memory.embedding) : null;
      const lexical = lexicalScore(normalizedQuery, memory.content);
      const score = semantic === null ? lexical : Math.max(0, semantic) * 0.8 + lexical * 0.2;
      return { id: memory.id, runId: memory.runId, kind: memory.kind, content: memory.content, metadata: memory.metadata, score, createdAt: memory.createdAt };
    })
    .filter((memory) => memory.score > 0.03)
    .sort((left, right) => right.score - left.score || right.createdAt.getTime() - left.createdAt.getTime())
    .slice(0, Math.max(1, Math.min(limit, 10)));
}

export async function rememberDeliveredRun(run: {
  id: string;
  objective: string;
  mode: string;
  technicalPlan: Array<{ title: string; detail: string; status: string }>;
  modifiedFiles: string[];
  testEvidence: Array<Record<string, unknown>>;
  blockers: Array<{ item: number; reason: string }>;
}) {
  const evidenceKinds = [...new Set(run.testEvidence.map((item) => String(item.kind ?? "unknown")))];
  const summary = [
    `Objective: ${run.objective}`,
    `Mode: ${run.mode}`,
    `Plan: ${run.technicalPlan.map((item) => `${item.title} (${item.status}) — ${item.detail}`).join("\n")}`,
    `Files: ${run.modifiedFiles.join(", ") || "none"}`,
    `Evidence kinds: ${evidenceKinds.join(", ") || "none"}`,
    `Blockers: ${run.blockers.map((item) => `${item.item}: ${item.reason}`).join("; ") || "none"}`,
  ].join("\n");
  return storeEngineeringMemory({ runId: run.id, kind: "delivered-run", content: summary, metadata: { mode: run.mode, evidenceKinds } });
}

export async function deleteEngineeringMemory(memoryId: string) {
  await db.delete(engineeringMemories).where(eq(engineeringMemories.id, memoryId));
}
