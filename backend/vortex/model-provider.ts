import { ENGINEERING_SYSTEM_PROMPT } from "./constitution";
import { compressContext, type CompressedContext, type ContextMessage } from "./context-manager";
import { getOllamaStatus } from "./ollama-adapter";
import { redactSensitiveText } from "./security";
import { allocateTokenBudgets, DEFAULT_PROMPT_TOKEN_BUDGET, estimateTokens, promptBudgetForContext, type TokenSection } from "./token-budget";

export type ModelMessage = { role: "system" | "user" | "assistant"; content: string; section?: TokenSection };
export type ModelGeneration =
  | { ok: true; provider: string; model: string; text: string; promptTokens: number | null; tokensGenerated: number | null; durationNs: number | null }
  | { ok: false; provider: string; model: string | null; error: string };

export type ModelUsageRecord = {
  runId: string | null;
  provider: string;
  model: string | null;
  success: boolean;
  promptTokens: number | null;
  completionTokens: number | null;
  sectionCharacters: { system: number; user: number; assistant: number; total: number };
  estimatedPromptTokens: number;
  estimatedPromptTokensBeforeCompression: number;
  promptTokenBudget: number;
  estimatedTokensBySection: Record<TokenSection, number>;
  droppedMessages: number;
  messageCount: number;
};

export type ModelUsageWriter = (record: ModelUsageRecord) => Promise<void>;

function selectedProvider() {
  const value = (process.env.VORTEX_LLM_PROVIDER ?? "ollama").trim().toLowerCase();
  return value === "openai-compatible" || value === "litellm" ? "openai-compatible" : value;
}

function configuredRemoteUrl() {
  const configured = process.env.VORTEX_LLM_BASE_URL?.trim();
  if (!configured) throw new Error("VORTEX_LLM_BASE_URL is required for the OpenAI-compatible provider.");
  const url = new URL(configured);
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (!localHost && url.protocol !== "https:") throw new Error("Remote language model endpoints must use HTTPS.");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Language model endpoint must use HTTP or HTTPS.");
  if (url.username || url.password) throw new Error("Credentials must be supplied through VORTEX_LLM_API_KEY, not embedded in the URL.");
  return url;
}

function endpoint(base: URL, suffix: string) {
  const url = new URL(base);
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname = `${prefix}${prefix.endsWith("/v1") ? "" : "/v1"}/${suffix}`;
  return url;
}

function validNonnegativeInteger(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export async function getConfiguredModelStatus(timeoutMs = 1_000) {
  const provider = selectedProvider();
  if (provider === "ollama") {
    const status = await getOllamaStatus(timeoutMs);
    return { ...status, provider };
  }
  if (provider !== "openai-compatible") {
    return { provider, available: false, configured: false, baseUrl: "", model: null, models: [] as string[], error: `Unsupported provider: ${provider}.` };
  }
  if (process.env.VORTEX_LLM_ALLOW_REMOTE !== "true") {
    return {
      provider,
      available: false,
      configured: Boolean(process.env.VORTEX_LLM_BASE_URL),
      baseUrl: "",
      model: process.env.VORTEX_LLM_MODEL ?? null,
      models: [] as string[],
      error: "Remote model use is disabled.",
    };
  }
  try {
    const url = endpoint(configuredRemoteUrl(), "models");
    const headers: Record<string, string> = {};
    if (process.env.VORTEX_LLM_API_KEY) headers.Authorization = `Bearer ${process.env.VORTEX_LLM_API_KEY}`;
    const response = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      return { provider, available: false, configured: true, baseUrl: url.origin, model: process.env.VORTEX_LLM_MODEL ?? null, models: [] as string[], error: `Provider returned HTTP ${response.status}.` };
    }
    const payload = (await response.json()) as { data?: Array<{ id?: string }> };
    const models = (payload.data ?? []).flatMap((item) => item.id ? [item.id] : []);
    const selected = process.env.VORTEX_LLM_MODEL?.trim() || models[0] || null;
    return { provider, available: process.env.VORTEX_LLM_ALLOW_REMOTE === "true" && Boolean(selected), configured: true, baseUrl: url.origin, model: selected, models, error: process.env.VORTEX_LLM_ALLOW_REMOTE === "true" ? null : "Remote model use is disabled." };
  } catch (error) {
    let baseUrl = "";
    try {
      baseUrl = new URL(process.env.VORTEX_LLM_BASE_URL ?? "").origin;
    } catch {
      // Leave malformed or credential-bearing configuration out of the dashboard response.
    }
    return { provider, available: false, configured: Boolean(process.env.VORTEX_LLM_BASE_URL), baseUrl, model: process.env.VORTEX_LLM_MODEL ?? null, models: [] as string[], error: error instanceof Error ? error.message : "Configured provider is unavailable." };
  }
}

async function configuredModelRequest(messages: ModelMessage[], json: boolean): Promise<ModelGeneration> {
  const provider = selectedProvider();
  const providerMessages = messages.map(({ role, content }) => ({ role, content }));
  if (provider === "ollama") {
    const baseUrl = (process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434").replace(/\/$/, "");
    const model = process.env.OLLAMA_MODEL?.trim();
    try {
      const numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 16_384);
      if (!Number.isSafeInteger(numCtx) || numCtx < 1) {
        return { ok: false, provider, model: model || null, error: "OLLAMA_NUM_CTX must be a positive integer." };
      }
      const tags = await fetch(`${baseUrl}/api/tags`, { cache: "no-store", signal: AbortSignal.timeout(1_500) });
      if (!tags.ok) return { ok: false, provider, model: model || null, error: `Ollama returned HTTP ${tags.status}.` };
      const payload = (await tags.json()) as { models?: Array<{ name?: string }> };
      const selectedModel = model || payload.models?.find((item) => item.name)?.name;
      if (!selectedModel) return { ok: false, provider, model: null, error: "No local Ollama model is installed." };
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({ model: selectedModel, messages: providerMessages, stream: false, think: false, options: { num_ctx: numCtx }, ...(json ? { format: "json" } : {}) }),
      });
      if (!response.ok) return { ok: false, provider, model: selectedModel, error: `Ollama chat returned HTTP ${response.status}.` };
      const result = (await response.json()) as { message?: { content?: string }; prompt_eval_count?: unknown; eval_count?: unknown; total_duration?: unknown };
      const text = result.message?.content?.trim();
      if (!text) return { ok: false, provider, model: selectedModel, error: "Ollama returned an empty response." };
      return {
        ok: true,
        provider,
        model: selectedModel,
        text,
        promptTokens: validNonnegativeInteger(result.prompt_eval_count),
        tokensGenerated: validNonnegativeInteger(result.eval_count),
        durationNs: validNonnegativeInteger(result.total_duration),
      };
    } catch (error) {
      return { ok: false, provider, model: model || null, error: error instanceof Error ? error.message : "Ollama is unavailable." };
    }
  }

  if (provider !== "openai-compatible") {
    return { ok: false, provider, model: null, error: `Unsupported VORTEX_LLM_PROVIDER: ${provider}.` };
  }
  if (process.env.VORTEX_LLM_ALLOW_REMOTE !== "true") {
    return { ok: false, provider, model: null, error: "Remote model use is disabled. Set VORTEX_LLM_ALLOW_REMOTE=true after reviewing the data-sharing boundary." };
  }

  const model = process.env.VORTEX_LLM_MODEL?.trim();
  if (!model) return { ok: false, provider, model: null, error: "VORTEX_LLM_MODEL is required for the OpenAI-compatible provider." };
  try {
    const url = endpoint(configuredRemoteUrl(), "chat/completions");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (process.env.VORTEX_LLM_API_KEY) headers.Authorization = `Bearer ${process.env.VORTEX_LLM_API_KEY}`;
    const response = await fetch(url, {
      method: "POST",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model,
        messages: providerMessages.map((message) => ({ ...message, content: redactSensitiveText(message.content) })),
        stream: false,
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    if (!response.ok) return { ok: false, provider, model, error: `Configured model provider returned HTTP ${response.status}.` };
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    const text = payload.choices?.[0]?.message?.content?.trim();
    if (!text) return { ok: false, provider, model, error: "Configured model provider returned an empty response." };
    return {
      ok: true,
      provider,
      model,
      text,
      promptTokens: validNonnegativeInteger(payload.usage?.prompt_tokens),
      tokensGenerated: validNonnegativeInteger(payload.usage?.completion_tokens),
      durationNs: null,
    };
  } catch (error) {
    return { ok: false, provider, model, error: error instanceof Error ? error.message : "Configured model provider is unavailable." };
  }
}

async function writeModelUsageRecord(record: ModelUsageRecord) {
  const { appendAuditEvent } = await import("./audit-engine");
  await appendAuditEvent({
    runId: record.runId,
    category: "model.usage",
    message: record.success ? "Model call usage recorded." : "Model call failure recorded.",
    payload: record,
  });
}

function usageRecord(context: CompressedContext, result: ModelGeneration, runId: string | null): ModelUsageRecord {
  const { messages } = context;
  const sectionCharacters = {
    system: messages.filter((message) => message.role === "system").reduce((total, message) => total + message.content.length, 0),
    user: messages.filter((message) => message.role === "user").reduce((total, message) => total + message.content.length, 0),
    assistant: messages.filter((message) => message.role === "assistant").reduce((total, message) => total + message.content.length, 0),
    total: messages.reduce((total, message) => total + message.content.length, 0),
  };
  return {
    runId,
    provider: result.provider,
    model: result.model,
    success: result.ok,
    promptTokens: result.ok ? result.promptTokens : null,
    completionTokens: result.ok ? result.tokensGenerated : null,
    sectionCharacters,
    estimatedPromptTokens: context.estimatedTokens,
    estimatedPromptTokensBeforeCompression: context.originalEstimatedTokens,
    promptTokenBudget: context.budgetTokens,
    estimatedTokensBySection: context.sectionTokens,
    droppedMessages: context.droppedMessages,
    messageCount: messages.length,
  };
}

function configuredPromptBudget() {
  return selectedProvider() === "ollama"
    ? promptBudgetForContext(Number(process.env.OLLAMA_NUM_CTX ?? 16_384))
    : DEFAULT_PROMPT_TOKEN_BUDGET;
}

function systemPolicy(systemPrompt?: string) {
  return systemPrompt && systemPrompt !== ENGINEERING_SYSTEM_PROMPT
    ? `${ENGINEERING_SYSTEM_PROMPT}\n\n${systemPrompt}`
    : ENGINEERING_SYSTEM_PROMPT;
}

/** A single task can use the prompt space normally reserved for conversation and tools. */
export function singleTaskPromptCapacity(systemPrompt?: string) {
  const maxTokens = configuredPromptBudget();
  const system = estimateTokens(systemPolicy(systemPrompt));
  const user = Math.max(0, maxTokens - system - 1);
  return { maxTokens, system, user };
}

export async function generateModelResponse(
  messages: ModelMessage[],
  options: { json?: boolean; systemPrompt?: string; runId?: string | null; containsRepositoryContent?: boolean; singleTask?: boolean } = {},
  usageWriter: ModelUsageWriter = writeModelUsageRecord,
) {
  const context: ContextMessage[] = [
    { role: "system", section: "system", content: systemPolicy(options.systemPrompt) },
    ...messages,
  ];
  let compressed: CompressedContext;
  try {
    if (options.singleTask) {
      if (messages.length !== 1 || messages[0].role !== "user" || messages[0].section) {
        throw new RangeError("Single-task prompts require exactly one user message.");
      }
      const { maxTokens, system, user } = singleTaskPromptCapacity(options.systemPrompt);
      if (estimateTokens(messages[0].content) > user || system >= maxTokens) {
        throw new RangeError("The task and its system policy exceed the configured prompt capacity.");
      }
      const sectionBudgets = allocateTokenBudgets(0);
      sectionBudgets.system = system;
      sectionBudgets.recentTurns = user;
      compressed = compressContext(context, { maxTokens, sectionBudgets });
    } else {
      compressed = compressContext(context, { maxRecentMessages: 12, maxTokens: configuredPromptBudget() });
    }
  } catch (error) {
    return {
      ok: false as const,
      provider: selectedProvider(),
      model: null,
      error: error instanceof Error ? error.message : "Prompt context could not be prepared within its token budget.",
    };
  }
  const provider = selectedProvider();
  const result = provider === "openai-compatible" && options.containsRepositoryContent
    ? { ok: false as const, provider, model: process.env.VORTEX_LLM_MODEL ?? null, error: "Remote model calls are disabled for requests containing repository content." }
    : await configuredModelRequest(compressed.messages, options.json ?? false);
  await usageWriter(usageRecord(compressed, result, options.runId ?? null));
  return result;
}

export async function generateEmbedding(input: string): Promise<number[] | null> {
  const model = process.env.VORTEX_EMBEDDING_MODEL?.trim();
  if (!model) return null;
  const provider = selectedProvider();
  const sanitizedInput = redactSensitiveText(input).slice(0, 8_000);

  try {
    if (provider === "ollama") {
      const baseUrl = (process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434").replace(/\/$/, "");
      const response = await fetch(`${baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({ model, input: sanitizedInput }),
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as { embeddings?: number[][] };
      const embedding = payload.embeddings?.[0];
      return validEmbedding(embedding) ? embedding : null;
    }

    if (provider !== "openai-compatible" || process.env.VORTEX_LLM_ALLOW_REMOTE !== "true") return null;
    const url = endpoint(configuredRemoteUrl(), "embeddings");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (process.env.VORTEX_LLM_API_KEY) headers.Authorization = `Bearer ${process.env.VORTEX_LLM_API_KEY}`;
    const response = await fetch(url, {
      method: "POST",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ model, input: sanitizedInput }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    const embedding = payload.data?.[0]?.embedding;
    return validEmbedding(embedding) ? embedding : null;
  } catch {
    return null;
  }
}

function validEmbedding(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 8_192 && value.every((item) => typeof item === "number" && Number.isFinite(item));
}
