import { z } from "zod";
import { WORKSPACE_ROOT } from "../workspace-root";
import { readWorkspaceFile } from "./execution-engine";
import { estimateTokens } from "./token-budget";
import { redactSensitiveText } from "./security";
import { getRepoMapIndex, indexRepoSource, rankRepoMapFiles, renderRepoMap } from "./repo-map";

const MAX_MAP_BUDGET = 1_500;
const MAX_SYMBOL_SEARCH_TOKENS = 800;
const MAX_SYMBOL_BODY_TOKENS = 2_500;

export const repoMapSchema = z.object({
  objective: z.string().trim().max(2_000).optional(),
  budget: z.number().int().min(100).max(MAX_MAP_BUDGET).default(1_000),
  limit: z.number().int().min(1).max(40).default(20),
  refresh: z.boolean().optional(),
}).strict();

export const findSymbolSchema = z.object({
  name: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(20).default(10),
}).strict();

export const readSymbolSchema = z.object({
  filePath: z.string().trim().min(1).max(512),
  name: z.string().trim().min(1).max(200),
}).strict();

type SymbolToolResult<T> =
  | { ok: true; data: T; durationMs: number }
  | { ok: false; error: string; durationMs: number };

export async function repoMap(input: unknown): Promise<SymbolToolResult<{
  text: string;
  tokenEstimate: number;
  fileCount: number;
  complete: boolean;
}>> {
  const startedAt = Date.now();
  try {
    const parsed = repoMapSchema.parse(input);
    const files = await getRepoMapIndex({ refresh: parsed.refresh });
    const ranked = rankRepoMapFiles(files, {
      objective: parsed.objective ?? "",
      plan: [],
      acceptanceCriteria: [],
      memoryReferences: [],
    }, parsed.limit);
    const safeFiles = ranked.map((file) => ({
      ...file,
      symbols: file.symbols.map((symbol) => ({ ...symbol, signature: redactSensitiveText(symbol.signature) })),
    }));
    const rendered = renderRepoMap(safeFiles, parsed.budget);
    return { ok: true, data: rendered, durationMs: Date.now() - startedAt };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Repository map could not be built.",
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function findSymbol(input: unknown): Promise<SymbolToolResult<{
  query: string;
  text: string;
  tokenEstimate: number;
  complete: boolean;
  symbols: Array<{
    filePath: string;
    name: string;
    kind: string;
    signature: string;
    exported: boolean;
    exportNames: string[];
    startLine: number;
    endLine: number;
  }>;
}>> {
  const startedAt = Date.now();
  try {
    const parsed = findSymbolSchema.parse(input);
    const files = await getRepoMapIndex();
    const query = parsed.name.toLowerCase();
    const symbols = files.flatMap((file) => file.symbols
      .filter((symbol) => symbol.name.toLowerCase() === query || symbol.name.toLowerCase().includes(query))
      .map((symbol) => ({
        filePath: file.filePath,
        name: symbol.name,
        kind: symbol.kind,
        signature: redactSensitiveText(symbol.signature),
        exported: symbol.exported,
        exportNames: symbol.exportNames,
        startLine: symbol.startLine,
        endLine: symbol.endLine,
      })));
    symbols.sort((left, right) => Number(right.name.toLowerCase() === query) - Number(left.name.toLowerCase() === query)
      || Number(right.exported) - Number(left.exported)
      || left.filePath.localeCompare(right.filePath)
      || left.startLine - right.startLine);
    const lines = [`Symbol matches for ${parsed.name}:`];
    const included: typeof symbols = [];
    let complete = true;
    for (const symbol of symbols.slice(0, parsed.limit)) {
      const line = `- ${symbol.filePath}:${symbol.startLine}-${symbol.endLine} ${symbol.signature}`;
      const candidate = [...lines, line].join("\n");
      if (estimateTokens(candidate) > MAX_SYMBOL_SEARCH_TOKENS) {
        complete = false;
        break;
      }
      lines.push(line);
      included.push(symbol);
    }
    const text = lines.join("\n");
    return {
      ok: true,
      data: { query: parsed.name, text, tokenEstimate: estimateTokens(text), complete, symbols: included },
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Symbol search failed.",
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function readSymbol(input: unknown, root = WORKSPACE_ROOT): Promise<SymbolToolResult<{
  filePath: string;
  name: string;
  content: string;
  startLine: number;
  endLine: number;
}>> {
  const startedAt = Date.now();
  try {
    const parsed = readSymbolSchema.parse(input);
    const file = await readWorkspaceFile(parsed.filePath, root);
    const indexed = await indexRepoSource(file.filePath, file.content);
    const symbol = indexed.symbols.find((candidate) => candidate.name === parsed.name);
    if (!symbol) throw new Error(`Symbol ${parsed.name} was not found in ${file.filePath}.`);
    const source = Buffer.from(file.content, "utf8").subarray(symbol.startIndex, symbol.endIndex).toString("utf8");
    const content = redactSensitiveText(source);
    if (estimateTokens(content) > MAX_SYMBOL_BODY_TOKENS) {
      throw new Error("This symbol exceeds the 2,500-token code budget; use readFile with a narrower line range.");
    }
    return {
      ok: true,
      data: { filePath: file.filePath, name: symbol.name, content, startLine: symbol.startLine, endLine: symbol.endLine },
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Symbol could not be read.",
      durationMs: Date.now() - startedAt,
    };
  }
}
