import { z } from "zod";
import { previewPatches, readWorkspaceFile, type PatchPreview } from "./execution-engine";
import { searchEngineeringMemory } from "./memory-engine";
import { inspectProject } from "./project-intelligence";
import { redactSensitiveText } from "./security";
import { expandReadRef, outlineFileContent, rememberFileRead } from "./read-cache";
import { estimateTokens } from "./token-budget";
import { WORKSPACE_ROOT } from "../workspace-root";
import {
  findSymbol as findSymbolTool,
  findSymbolSchema,
  readSymbol as readSymbolTool,
  readSymbolSchema,
  repoMap as repoMapTool,
  repoMapSchema,
} from "./symbol-tools";
import { useSkillSchema } from "./skills-engine";
// ---------------------------------------------------------------------------
// Zod schemas for developer tool inputs
// ---------------------------------------------------------------------------

export const readFileSchema = z.object({
  filePath: z.string().trim().min(1).max(512).optional(),
  startLine: z.number().int().min(1).max(100_000).optional(),
  endLine: z.number().int().min(1).max(100_000).optional(),
  expandRef: z.string().trim().min(1).max(128).optional(),
}).strict();

export type ReadFileInput = z.infer<typeof readFileSchema>;

export const proposePatchSchema = z.object({
  filePath: z.string().trim().min(1).max(400),
  operation: z.enum(["modify", "create"]),
  searchBlock: z.string().max(60_000).optional(),
  replaceBlock: z.string().max(60_000),
  rationale: z.string().trim().min(8).max(1_000),
}).strict();

export type ProposedPatch = z.infer<typeof proposePatchSchema>;

export const searchDocumentationSchema = z.object({
  query: z.string().trim().min(1).max(1_000, "Search query is required."),
  limit: z.number().int().min(1).max(10).default(5),
}).strict();

export type SearchDocumentationInput = z.infer<typeof searchDocumentationSchema>;

export type RepoMapInput = z.infer<typeof repoMapSchema>;
export type FindSymbolInput = z.infer<typeof findSymbolSchema>;
export type ReadSymbolInput = z.infer<typeof readSymbolSchema>;
export type UseSkillInput = z.infer<typeof useSkillSchema>;

export type ToolResult<T = unknown> = {
  ok: boolean;
  data?: T;
  error?: string;
  durationMs: number;
};

// ---------------------------------------------------------------------------
// Developer tools
// ---------------------------------------------------------------------------

export async function readFileTool(
  input: unknown,
  sessionId = "direct-read",
  root = WORKSPACE_ROOT,
): Promise<ToolResult<{
  content: string;
  filePath: string;
  ref: string;
  hash: string;
  lineCount: number;
  unchanged: boolean;
  outline: boolean;
  startLine?: number;
  endLine?: number;
}>> {
  const startedAt = Date.now();
  try {
    const parsed = readFileSchema.parse(input);
    if (Boolean(parsed.filePath) === Boolean(parsed.expandRef)) {
      throw new Error("Provide exactly one of filePath or expandRef.");
    }
    if ((parsed.startLine === undefined) !== (parsed.endLine === undefined)) {
      throw new Error("startLine and endLine must be supplied together.");
    }
    if (parsed.startLine !== undefined && parsed.endLine !== undefined) {
      if (parsed.endLine < parsed.startLine) throw new Error("endLine must be greater than or equal to startLine.");
      if (parsed.endLine - parsed.startLine >= 200) throw new Error("Read ranges are limited to 200 lines; request a smaller range.");
    }

    let filePath: string;
    let fullContent: string;
    let lineCount: number;
    let ref: string;
    let hash: string;
    let unchanged = false;
    if (parsed.expandRef) {
      const cached = expandReadRef(sessionId, parsed.expandRef);
      if (!cached) throw new Error("Read reference expired or belongs to a different session; read the file again.");
      filePath = cached.filePath;
      fullContent = cached.content;
      lineCount = fullContent.split(/\r?\n/).length;
      ref = parsed.expandRef;
      hash = cached.hash;
    } else {
      const file = await readWorkspaceFile(parsed.filePath ?? "", root);
      filePath = file.filePath;
      fullContent = file.content;
      lineCount = file.lines;
      const cached = rememberFileRead(sessionId, filePath, fullContent);
      ref = cached.ref;
      hash = cached.hash;
      unchanged = cached.unchanged;
    }

    const hasRange = parsed.startLine !== undefined && parsed.endLine !== undefined;
    if (!hasRange && unchanged) {
      return {
        ok: true,
        data: { content: "", filePath, ref, hash, lineCount, unchanged: true, outline: false },
        durationMs: Date.now() - startedAt,
      };
    }

    let content: string;
    let outline = false;
    let startLine: number | undefined;
    let endLine: number | undefined;
    if (hasRange) {
      startLine = parsed.startLine as number;
      endLine = parsed.endLine as number;
      if (endLine > lineCount) throw new Error(`Requested line ${endLine} is beyond the end of ${filePath} (${lineCount} lines).`);
      content = fullContent.split(/\r?\n/).slice(startLine - 1, endLine).join("\n");
    } else {
      const outlineResult = outlineFileContent(fullContent);
      content = outlineResult.content;
      outline = outlineResult.outline;
    }

    content = redactSensitiveText(content);
    if (estimateTokens(content) > 2_500) {
      throw new Error("This read exceeds the 2,500-token code budget; request a smaller line range.");
    }
    return {
      ok: true,
      data: { content, filePath, ref, hash, lineCount, unchanged, outline, ...(startLine ? { startLine, endLine } : {}) },
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to read file.",
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function proposePatchTool(
  input: unknown,
  root?: string,
): Promise<ToolResult<{ patch: ProposedPatch; preview: PatchPreview }>> {
  const startedAt = Date.now();
  try {
    const patch = proposePatchSchema.parse(input);
    const preview = (await previewPatches([patch], root ?? WORKSPACE_ROOT))[0];
    if (!preview || !preview.ok) {
      return {
        ok: false,
        error: preview?.error ?? "Diff could not be previewed.",
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      ok: true,
      data: { patch, preview },
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Patch could not be previewed.",
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function searchDocumentationTool(input: unknown): Promise<ToolResult<{ results: Array<{ title: string; content: string; source: string }> }>> {
  const startedAt = Date.now();
  try {
    const parsed = searchDocumentationSchema.parse(input);
    const memories = await searchEngineeringMemory(parsed.query, parsed.limit);
    const results = memories.map((memory) => ({
      title: `${memory.kind} · ${memory.createdAt.toISOString().slice(0, 10)}`,
      content: redactSensitiveText(memory.content),
      source: "engineering-memory",
    }));
    return {
      ok: true,
      data: { results },
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Documentation search failed.",
      durationMs: Date.now() - startedAt,
    };
  }
}

export type DeveloperTool =
  | "readFile"
  | "repoMap"
  | "findSymbol"
  | "readSymbol"
  | "useSkill"
  | "proposePatch"
  | "searchDocumentation";

export const DEVELOPER_TOOLS: Record<DeveloperTool, { name: string; description: string; inputSchema: z.ZodTypeAny }> = {
  readFile: {
    name: "readFile",
    description: "Read a workspace file, exact line range, large-file outline, or cached read reference.",
    inputSchema: readFileSchema,
  },
  repoMap: {
    name: "repoMap",
    description: "Return an objective-ranked repository map of file imports, exports, and symbol signatures within a token budget.",
    inputSchema: repoMapSchema,
  },
  findSymbol: {
    name: "findSymbol",
    description: "Find exact or partial symbol-name matches with file paths, exports, line ranges, and signatures.",
    inputSchema: findSymbolSchema,
  },
  readSymbol: {
    name: "readSymbol",
    description: "Read one symbol body from a jailed workspace path without returning neighboring file content.",
    inputSchema: readSymbolSchema,
  },
  useSkill: {
    name: "useSkill",
    description: "Load one validated skill body and up to three explicitly linked Markdown references into the run context.",
    inputSchema: useSkillSchema,
  },
  proposePatch: {
    name: "proposePatch",
    description: "Preview a file patch for explicit staging and approval. This tool never writes files.",
    inputSchema: proposePatchSchema,
  },
  searchDocumentation: {
    name: "searchDocumentation",
    description: "Search engineering memory and project context for relevant documentation.",
    inputSchema: searchDocumentationSchema,
  },
};

export { findSymbolTool, readSymbolTool, repoMapTool };
