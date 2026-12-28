import { ENGINEERING_SYSTEM_PROMPT } from "./constitution";
import { compressContext, type CompressedContext, type ContextMessage } from "./context-manager";
import { promptBudgetForContext } from "./token-budget";

export type OllamaStatus = {
  available: boolean;
  configured: boolean;
  baseUrl: string;
  model: string | null;
  models: string[];
  error: string | null;
};

function ollamaBaseUrl() {
  const configured = process.env.OLLAMA_BASE_URL?.trim();
  return (configured || "http://127.0.0.1:11434").replace(/\/$/, "");
}

export async function getOllamaStatus(timeoutMs = 900): Promise<OllamaStatus> {
  const baseUrl = ollamaBaseUrl();
  try {
    const response = await fetch(`${baseUrl}/api/tags`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return {
        available: false,
        configured: Boolean(process.env.OLLAMA_BASE_URL),
        baseUrl,
        model: process.env.OLLAMA_MODEL ?? null,
        models: [],
        error: `Ollama returned HTTP ${response.status}.`,
      };
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    const models = (payload.models ?? []).flatMap((item) => (item.name ? [item.name] : []));
    return {
      available: true,
      configured: Boolean(process.env.OLLAMA_BASE_URL),
      baseUrl,
      model: process.env.OLLAMA_MODEL || models[0] || null,
      models,
      error: null,
    };
  } catch (error) {
    return {
      available: false,
      configured: Boolean(process.env.OLLAMA_BASE_URL),
      baseUrl,
      model: process.env.OLLAMA_MODEL ?? null,
      models: [],
      error: error instanceof Error ? error.message : "Ollama is not reachable.",
    };
  }
}

export async function askLocalModel(
  message: string,
  history: Array<{ role: "user" | "assistant"; content: string }> = [],
) {
  const status = await getOllamaStatus(1_500);
  if (!status.available || !status.model) {
    return {
      ok: false as const,
      provider: "ollama-local",
      status,
      answer: null,
      error: "No local Ollama model is available. Configure OLLAMA_BASE_URL and install a model to enable model-backed chat.",
    };
  }

  const contextMessages: ContextMessage[] = [
    { role: "system", section: "system", content: ENGINEERING_SYSTEM_PROMPT },
    ...history.slice(-10),
    { role: "user", section: "recentTurns", content: message },
  ];
  const numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 16_384);
  if (!Number.isSafeInteger(numCtx) || numCtx < 1) {
    return {
      ok: false as const,
      provider: "ollama-local",
      status,
      answer: null,
      error: "OLLAMA_NUM_CTX must be a positive integer.",
    };
  }

  let compressed: CompressedContext;
  try {
    compressed = compressContext(contextMessages, { maxRecentMessages: 12, maxTokens: promptBudgetForContext(numCtx) });
  } catch (error) {
    return {
      ok: false as const,
      provider: "ollama-local",
      status,
      answer: null,
      error: error instanceof Error ? error.message : "Prompt context could not be prepared within its token budget.",
    };
  }

  try {
    const response = await fetch(`${status.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(35_000),
      body: JSON.stringify({
        model: status.model,
        messages: compressed.messages.map(({ role, content }) => ({ role, content })),
        stream: false,
        think: false,
        options: { num_ctx: numCtx },
      }),
    });
    if (!response.ok) {
      return {
        ok: false as const,
        provider: "ollama-local",
        status,
        answer: null,
        error: `Ollama chat failed with HTTP ${response.status}.`,
      };
    }
    const payload = (await response.json()) as {
      message?: { content?: string };
      total_duration?: number;
      eval_count?: number;
      prompt_eval_count?: unknown;
    };
    const answer = payload.message?.content?.trim();
    if (!answer) {
      return {
        ok: false as const,
        provider: "ollama-local",
        status,
        answer: null,
        error: "Ollama returned no message content.",
      };
    }
    return {
      ok: true as const,
      provider: "ollama-local",
      status,
      answer,
      totalDurationNs: payload.total_duration ?? null,
      tokensGenerated: payload.eval_count ?? null,
      promptTokens: typeof payload.prompt_eval_count === "number" && Number.isSafeInteger(payload.prompt_eval_count) && payload.prompt_eval_count >= 0 ? payload.prompt_eval_count : null,
      context: {
        keptMessages: compressed.keptMessages,
        droppedMessages: compressed.droppedMessages,
        estimatedPromptTokens: compressed.estimatedTokens,
        estimatedPromptTokensBeforeCompression: compressed.originalEstimatedTokens,
        promptTokenBudget: compressed.budgetTokens,
      },
    };
  } catch (error) {
    return {
      ok: false as const,
      provider: "ollama-local",
      status,
      answer: null,
      error: error instanceof Error ? error.message : "Local model request failed.",
    };
  }
}
