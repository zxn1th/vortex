import { readFileSync } from "node:fs";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { generateModelResponse, type ModelMessage } from "./model-provider";
import {
  readFileTool,
  proposePatchTool,
  searchDocumentationTool,
  findSymbolTool,
  readSymbolTool,
  repoMapTool,
  DEVELOPER_TOOLS,
  type ProposedPatch,
  DeveloperTool,
  type ToolResult,
} from "./dev-tools";
import { routeToDepartment } from "./departments";
import { buildSkillPromptContext, getSkillCatalog, loadDepartmentSkills, useSkill as loadSkill, useSkillSchema, type LoadedSkill, type SkillActivationRecord, type SkillEngineOptions } from "./skills-engine";
import type { FilePatch, PatchPreview } from "./execution-engine";
import { redactSensitiveText } from "./security";
import { compressToolOutput } from "./output-compressor";
import type { TokenSection } from "./token-budget";
import { WORKSPACE_ROOT } from "../workspace-root";

export type ReactAgentDependencies = {
  generateModelResponse?: typeof generateModelResponse;
  workspaceRoot?: string;
  history?: Array<Pick<ModelMessage, "role" | "content">>;
  recordSkillActivation?: (record: SkillActivationRecord & { runId: string | null }) => Promise<void>;
};

const REACT_TOOL_NAMES = ["readFile", "repoMap", "findSymbol", "readSymbol", "useSkill", "proposePatch", "searchDocumentation"] as const satisfies readonly DeveloperTool[];

const reactToolResponseSchema = z.object({
  action: z.literal("tool"),
  thought: z.string().max(1_200),
  toolName: z.enum(REACT_TOOL_NAMES),
  toolArgs: z.record(z.string(), z.unknown()),
}).strict();

const reactFinalResponseSchema = z.object({
  action: z.literal("final"),
  thought: z.string().max(1_200),
  finalAnswer: z.string().trim().min(1).max(8_000),
}).strict();

const reactResponseSchema = z.discriminatedUnion("action", [reactToolResponseSchema, reactFinalResponseSchema]);

type ValidatedReactResponse =
  | { action: "tool"; thought: string; toolName: DeveloperTool; toolArgs: Record<string, unknown> }
  | { action: "final"; thought: string; finalAnswer: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issueSummary(issues: Array<{ path: PropertyKey[]; message: string }>) {
  return issues.slice(0, 8).map((issue) => `${issue.path.map(String).join(".") || "response"}: ${issue.message}`).join("; ");
}

function validateReactResponse(text: string): { success: true; data: ValidatedReactResponse } | { success: false; error: string } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return { success: false, error: "response is not valid JSON" };
  }

  const response = reactResponseSchema.safeParse(decoded);
  if (!response.success) return { success: false, error: issueSummary(response.error.issues) };
  if (response.data.action === "final") return { success: true, data: response.data };

  const toolArgs = DEVELOPER_TOOLS[response.data.toolName].inputSchema.safeParse(response.data.toolArgs);
  if (!toolArgs.success) return { success: false, error: issueSummary(toolArgs.error.issues) };
  if (!isRecord(toolArgs.data)) return { success: false, error: "toolArgs must be an object" };
  return {
    success: true,
    data: { ...response.data, toolArgs: toolArgs.data },
  };
}

export type StreamEvent = {
  kind:
    | "thought"
    | "action"
    | "tool-call-start"
    | "tool-call-result"
    | "observation"
    | "code-artifact"
    | "text-delta"
    | "text-done"
    | "error"
    | "done";
  sessionId: string;
  timestamp: string;
  text?: string;
  toolName?: DeveloperTool;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
  artifactId?: string;
  artifactTitle?: string;
  artifactLanguage?: string;
  artifactContent?: string;
  patch?: FilePatch;
  preview?: PatchPreview;
  proposedPatches?: FilePatch[];
  errorCode?: string;
  errorMessage?: string;
};

const MAX_ITERATIONS = 10;
const MAX_REPAIR_RETRIES = 2;
const MAX_PATCH_BUFFER_SESSIONS = 100;
const PATCH_BUFFER_TTL_MS = 30 * 60 * 1_000;

const sessionPatchBuffers = new Map<string, { updatedAt: number; patches: FilePatch[] }>();

function nowISO() {
  return new Date().toISOString();
}

function getSessionPatchBuffer(sessionId: string) {
  const now = Date.now();
  for (const [id, entry] of sessionPatchBuffers) {
    if (now - entry.updatedAt > PATCH_BUFFER_TTL_MS) sessionPatchBuffers.delete(id);
  }
  let entry = sessionPatchBuffers.get(sessionId);
  if (!entry) {
    if (sessionPatchBuffers.size >= MAX_PATCH_BUFFER_SESSIONS) {
      const oldest = [...sessionPatchBuffers.entries()].sort((left, right) => left[1].updatedAt - right[1].updatedAt)[0];
      if (oldest) sessionPatchBuffers.delete(oldest[0]);
    }
    entry = { updatedAt: now, patches: [] };
    sessionPatchBuffers.set(sessionId, entry);
  }
  entry.updatedAt = now;
  return entry.patches;
}

const SYSTEM_PROMPT = readFileSync(fileURLToPath(new URL("../../prompts/react-system-prompt.md", import.meta.url)), "utf8");

async function callTool(
  toolName: DeveloperTool,
  args: Record<string, unknown>,
  sessionId: string,
  proposedPatches: FilePatch[],
  workspaceRoot: string,
  onPatchPreview: (proposal: { patch: FilePatch; preview: PatchPreview }) => void,
  activeSkills: LoadedSkill[],
  skillOptions: SkillEngineOptions,
): Promise<ToolResult> {
  const start = Date.now();
  switch (toolName) {
    case "readFile":
      return readFileTool(args, sessionId, workspaceRoot);
    case "repoMap":
      return repoMapTool(args);
    case "findSymbol":
      return findSymbolTool(args);
    case "readSymbol":
      return readSymbolTool(args, workspaceRoot);
    case "useSkill": {
      const parsed = useSkillSchema.parse(args);
      return loadSkill(parsed, activeSkills, skillOptions);
    }
    case "proposePatch": {
      const result = await proposePatchTool(args, workspaceRoot);
      if (!result.ok || !result.data) return result;
      const patch: ProposedPatch = { ...result.data.patch, filePath: result.data.preview.filePath };
      const existingIndex = proposedPatches.findIndex((item) => item.filePath === patch.filePath);
      if (existingIndex === -1 && proposedPatches.length >= 20) {
        return { ok: false, error: "A proposal can contain no more than 20 files.", durationMs: Date.now() - start };
      }
      if (existingIndex === -1) proposedPatches.push(patch);
      else proposedPatches[existingIndex] = patch;
      onPatchPreview({ patch, preview: result.data.preview });
      return { ...result, data: { patch, preview: result.data.preview } };
    }
    case "searchDocumentation":
      return searchDocumentationTool(args);
    default:
      return { ok: false, error: `Unknown tool: ${toolName}`, durationMs: Date.now() - start };
  }
}

function formatObservation(toolName: DeveloperTool, toolArgs: Record<string, unknown>, result: ToolResult) {
  if (toolName === "useSkill") {
    const data = result.ok && result.data && typeof result.data === "object"
      ? result.data as { name?: string; tokenEstimate?: number; references?: Array<{ path?: string }> }
      : null;
    const references = data?.references?.map((reference) => reference.path).filter(Boolean) ?? [];
    return {
      section: "observation" as const,
      text: data
        ? `Skill ${data.name ?? "unknown"} is active (${data.tokenEstimate ?? 0} estimated tokens${references.length ? `; references: ${references.join(", ")}` : ""}).`
        : `Skill load failed: ${String(result.error ?? "Skill unavailable.")}`,
    };
  }

  if (toolName === "repoMap" && result.ok && result.data && typeof result.data === "object") {
    const data = result.data as { text?: string };
    return { section: "repoMap" as const, text: data.text ?? "Repository map returned no entries." };
  }

  if (toolName === "findSymbol" && result.ok && result.data && typeof result.data === "object") {
    const data = result.data as { text?: string; query?: string };
    return {
      section: "repoMap" as const,
      text: data.text ?? `Symbol search returned no entries for ${data.query ?? String(toolArgs.name ?? "query")}.`,
    };
  }

  if (toolName === "readSymbol" && result.ok && result.data && typeof result.data === "object") {
    const data = result.data as { filePath?: string; name?: string; content?: string; startLine?: number; endLine?: number };
    return {
      section: "recentTurns" as const,
      text: `Tool readSymbol succeeded: ${data.filePath ?? "unknown"} · ${data.name ?? "symbol"} (lines ${data.startLine ?? "?"}-${data.endLine ?? "?"}).\n${data.content ?? ""}`,
    };
  }

  if (toolName === "readFile" && result.ok && result.data && typeof result.data === "object") {
    const data = result.data as {
      content?: string;
      filePath?: string;
      hash?: string;
      ref?: string;
      unchanged?: boolean;
      outline?: boolean;
      startLine?: number;
      endLine?: number;
      lineCount?: number;
    };
    if (data.unchanged) {
      return {
        section: "observation" as const,
        text: `Tool readFile: ${data.filePath} is unchanged (sha256 ${data.hash}). Cached reference ${data.ref}; use expandRef with startLine/endLine to retrieve needed lines.`,
      };
    }
    const range = data.startLine && data.endLine ? `lines ${data.startLine}-${data.endLine}` : `${data.lineCount ?? "?"} lines${data.outline ? ", structural outline" : ""}`;
    return {
      section: "recentTurns" as const,
      text: `Tool readFile succeeded: ${data.filePath} (${range}, sha256 ${data.hash}, ref ${data.ref}).\n${data.content ?? ""}`,
    };
  }

  if (toolName === "proposePatch" && result.ok && result.data && typeof result.data === "object") {
    const data = result.data as { preview?: { filePath?: string; operation?: string; additions?: number; deletions?: number } };
    return {
      section: "observation" as const,
      text: `Patch preview is ready for ${data.preview?.filePath ?? "the requested file"} (${data.preview?.operation ?? "modify"}; +${data.preview?.additions ?? 0}/-${data.preview?.deletions ?? 0} lines). Review the code artifact before staging.`,
    };
  }

  const raw = result.ok
    ? `Tool ${toolName} succeeded: ${JSON.stringify(result.data)}`
    : `Tool ${toolName} failed: ${String(result.error ?? "Unknown tool error.")}`;
  return {
    section: "observation" as const satisfies TokenSection,
    text: compressToolOutput(raw, { maxTokens: 500 }).text,
  };
}

export async function* runReActAgent(
  sessionId: string,
  userMessage: string,
  runId: string | null,
  dependencies: ReactAgentDependencies = {},
): AsyncGenerator<StreamEvent, void, unknown> {
  const model = dependencies.generateModelResponse ?? generateModelResponse;
  const workspaceRoot = dependencies.workspaceRoot ?? WORKSPACE_ROOT;
  const proposedPatches = getSessionPatchBuffer(sessionId);
  const recordSkillActivation = dependencies.recordSkillActivation ?? (async (record: SkillActivationRecord & { runId: string | null }) => {
    try {
      const { appendAuditEvent } = await import("./audit-engine");
      await appendAuditEvent({
        runId: record.runId,
        category: "skill.activated",
        message: `Activated skill ${record.name}.`,
        payload: { skill: record.name, reason: record.reason, ...(record.departmentId ? { departmentId: record.departmentId } : {}) },
      });
    } catch {
      console.warn("VORTEX skill activation audit failed.");
    }
  });
  const skillOptions: SkillEngineOptions = {
    workspaceRoot,
    onActivate: (record) => recordSkillActivation({ ...record, runId }),
  };
  const catalog = await getSkillCatalog({ workspaceRoot });
  const promptContext = buildSkillPromptContext(catalog);
  const department = routeToDepartment(userMessage);
  const activeSkills = await loadDepartmentSkills(department.id, skillOptions);
  const history: ModelMessage[] = [
    ...(dependencies.history ?? []).filter((message) => message.role !== "system").slice(-12),
    { role: "user", content: userMessage },
  ];

  let iteration = 0;
  let repairAttempts = 0;
  while (iteration < MAX_ITERATIONS) {
    iteration += 1;

    yield {
      kind: "thought",
      sessionId,
      timestamp: nowISO(),
      text: `Thinking (iteration ${iteration}/${MAX_ITERATIONS})...`,
    };

    const pinnedSkillMessages: ModelMessage[] = [
      { role: "user", content: promptContext.skillCatalog, section: "skillCatalog" },
      ...activeSkills.map((skill) => ({ role: "user" as const, content: skill.context, section: "activeSkillBodies" as const })),
    ];
    const modelMessages = [...history];
    modelMessages.splice(1, 0, ...pinnedSkillMessages);
    const modelResult = await model(modelMessages, {
      json: true,
      systemPrompt: `${SYSTEM_PROMPT.trim()}\n\n${promptContext.coreRules}`,
      runId,
      containsRepositoryContent: true,
    });
    if (!modelResult.ok) {
      yield {
        kind: "error",
        sessionId,
        timestamp: nowISO(),
        errorCode: "model_unavailable",
        errorMessage: modelResult.error,
      };
      return;
    }

    const validation = validateReactResponse(modelResult.text);
    if (!validation.success) {
      if (repairAttempts < MAX_REPAIR_RETRIES) {
        repairAttempts += 1;
        history.push({ role: "assistant", content: modelResult.text });
        history.push({
          role: "user",
          content: `Your previous response failed validation: ${validation.error}. Return one corrected JSON object using only a listed tool and its exact arguments, or a valid final response.`,
        });
        continue;
      }
      yield {
        kind: "error",
        sessionId,
        timestamp: nowISO(),
        errorCode: "invalid_model_response",
        errorMessage: "The model did not return a valid response after two repair attempts.",
      };
      return;
    }
    repairAttempts = 0;
    const parsed = validation.data;

    const thought = parsed.thought ?? "No thought recorded.";
    yield {
      kind: "thought",
      sessionId,
      timestamp: nowISO(),
      text: thought,
    };

    history.push({ role: "assistant", content: modelResult.text });

    if (parsed.action === "final") {
      const finalAnswer = parsed.finalAnswer;
      yield {
        kind: "text-delta",
        sessionId,
        timestamp: nowISO(),
        text: finalAnswer,
      };
      yield { kind: "text-done", sessionId, timestamp: nowISO() };
      break;
    }

    const toolName = parsed.toolName;
    const toolArgs = parsed.toolArgs;

    yield {
      kind: "tool-call-start",
      sessionId,
      timestamp: nowISO(),
      toolName,
      toolArgs,
    };

    const patchPreview: { current: { patch: FilePatch; preview: PatchPreview } | null } = { current: null };
    let toolResult: ToolResult;
    try {
      toolResult = await callTool(toolName, toolArgs, sessionId, proposedPatches, workspaceRoot, (proposal) => {
        patchPreview.current = proposal;
      }, activeSkills, skillOptions);
    } catch (error) {
      toolResult = { ok: false, error: error instanceof Error ? error.message : "Tool execution failed.", durationMs: 0 };
    }

    yield {
      kind: "tool-call-result",
      sessionId,
      timestamp: nowISO(),
      toolName,
      toolArgs,
      toolResult: toolResult.ok
        ? toolName === "useSkill" && toolResult.data && typeof toolResult.data === "object"
          ? (() => {
            const result = toolResult.data as { name?: string; alreadyActive?: boolean; references?: Array<{ path: string }>; tokenEstimate?: number };
            return { name: result.name, alreadyActive: result.alreadyActive, references: result.references?.map(({ path }) => path) ?? [], tokenEstimate: result.tokenEstimate };
          })()
          : toolResult.data
        : { error: toolResult.error },
    };

    const observation = formatObservation(toolName, toolArgs, toolResult);

    yield {
      kind: "observation",
      sessionId,
      timestamp: nowISO(),
      text: observation.text,
    };

    history.push({ role: "user", content: observation.text, section: observation.section });

    const proposal = patchPreview.current;
    if (toolName === "proposePatch" && toolResult.ok && proposal) {
      const { patch, preview } = proposal;
      const filePath = patch.filePath;
      if (filePath) {
        const diff = preview.diff.map((line) => `${line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}${line.text}`).join("\n");
        yield {
          kind: "code-artifact",
          sessionId,
          timestamp: nowISO(),
          artifactTitle: filePath,
          artifactLanguage: filePath.endsWith(".ts") || filePath.endsWith(".tsx") ? "typescript" : filePath.endsWith(".js") ? "javascript" : "text",
          artifactContent: redactSensitiveText(diff),
          patch,
          preview,
        };
      }
    }
  }

  if (iteration >= MAX_ITERATIONS) {
    yield {
      kind: "text-delta",
      sessionId,
      timestamp: nowISO(),
      text: "Reached maximum iteration limit. Please review the results above and provide further direction if needed.",
    };
  }

  yield { kind: "done", sessionId, timestamp: nowISO(), proposedPatches };
}
