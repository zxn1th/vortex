import assert from "node:assert/strict";
import { test } from "node:test";

test("Ollama uses OLLAMA_NUM_CTX and returns prompt token usage", async () => {
  const oldEnvironment = {
    provider: process.env.VORTEX_LLM_PROVIDER,
    baseUrl: process.env.OLLAMA_BASE_URL,
    model: process.env.OLLAMA_MODEL,
    numCtx: process.env.OLLAMA_NUM_CTX,
  };
  const originalFetch = globalThis.fetch;
  const chatRequests: Record<string, unknown>[] = [];
  const usageRecords: Array<{
    promptTokens: number | null;
    completionTokens: number | null;
    sectionCharacters: { user: number; total: number };
    estimatedPromptTokens: number;
    estimatedPromptTokensBeforeCompression: number;
    promptTokenBudget: number;
    estimatedTokensBySection: Record<string, number>;
    droppedMessages: number;
  }> = [];
  process.env.VORTEX_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
  process.env.OLLAMA_MODEL = "vortex-test-model";
  process.env.OLLAMA_NUM_CTX = "4096";
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "vortex-test-model" }] }), { status: 200 });
    }
    chatRequests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({
      message: { content: "ok" },
      prompt_eval_count: 37,
      eval_count: 9,
      total_duration: 2_000_000_000,
    }), { status: 200 });
  };

  try {
    const { generateModelResponse } = await import("../vortex/model-provider");
    const result = await generateModelResponse(
      [{ role: "user", content: "short test prompt" }],
      { json: true, systemPrompt: "Caller-specific tool contract." },
      async (record) => { usageRecords.push(record); },
    );

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.promptTokens, 37);
    assert.equal(result.tokensGenerated, 9);
    const options = chatRequests[0]?.options as Record<string, unknown> | undefined;
    assert.equal(options?.num_ctx, 4096);
    const requestMessages = chatRequests[0]?.messages as Array<Record<string, unknown>>;
    const systemPrompt = requestMessages.filter((message) => message.role === "system").map((message) => String(message.content)).join("\n");
    assert.match(systemPrompt, /16 permanent engineering directives/);
    assert.match(systemPrompt, /Caller-specific tool contract\./);
    assert.deepEqual(usageRecords.map(({ promptTokens, completionTokens }) => ({ promptTokens, completionTokens })), [
      { promptTokens: 37, completionTokens: 9 },
    ]);
    assert.equal(usageRecords[0]?.sectionCharacters.user, "short test prompt".length);
    assert.equal(JSON.stringify(usageRecords[0]).includes("short test prompt"), false);
    assert.ok(usageRecords[0]!.estimatedPromptTokens <= usageRecords[0]!.estimatedPromptTokensBeforeCompression);
    assert.ok(usageRecords[0]!.estimatedPromptTokens <= usageRecords[0]!.promptTokenBudget);
    assert.equal(usageRecords[0]!.promptTokenBudget, 2_048);
    assert.equal(requestMessages.some((message) => "section" in message), false, "internal token section labels must not leak to the provider API");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      VORTEX_LLM_PROVIDER: oldEnvironment.provider,
      OLLAMA_BASE_URL: oldEnvironment.baseUrl,
      OLLAMA_MODEL: oldEnvironment.model,
      OLLAMA_NUM_CTX: oldEnvironment.numCtx,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("OpenAI-compatible usage records prompt and completion token counts", async () => {
  const oldEnvironment = {
    provider: process.env.VORTEX_LLM_PROVIDER,
    allowRemote: process.env.VORTEX_LLM_ALLOW_REMOTE,
    baseUrl: process.env.VORTEX_LLM_BASE_URL,
    model: process.env.VORTEX_LLM_MODEL,
    apiKey: process.env.VORTEX_LLM_API_KEY,
  };
  const originalFetch = globalThis.fetch;
  const usageRecords: Array<{ promptTokens: number | null; completionTokens: number | null }> = [];
  process.env.VORTEX_LLM_PROVIDER = "openai-compatible";
  process.env.VORTEX_LLM_ALLOW_REMOTE = "true";
  process.env.VORTEX_LLM_BASE_URL = "http://127.0.0.1:8333/v1";
  process.env.VORTEX_LLM_MODEL = "vortex-test-model";
  delete process.env.VORTEX_LLM_API_KEY;
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: "ok" } }],
    usage: { prompt_tokens: 51, completion_tokens: 14 },
  }), { status: 200 });

  try {
    const { generateModelResponse } = await import("../vortex/model-provider");
    const result = await generateModelResponse(
      [{ role: "user", content: "a local mocked request" }],
      {},
      async (record) => { usageRecords.push(record); },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.promptTokens, 51);
    assert.equal(result.tokensGenerated, 14);
    assert.deepEqual(usageRecords.map(({ promptTokens, completionTokens }) => ({ promptTokens, completionTokens })), [
      { promptTokens: 51, completionTokens: 14 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      VORTEX_LLM_PROVIDER: oldEnvironment.provider,
      VORTEX_LLM_ALLOW_REMOTE: oldEnvironment.allowRemote,
      VORTEX_LLM_BASE_URL: oldEnvironment.baseUrl,
      VORTEX_LLM_MODEL: oldEnvironment.model,
      VORTEX_LLM_API_KEY: oldEnvironment.apiKey,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("remote model requests are blocked when the request includes repository content", async () => {
  const oldEnvironment = {
    provider: process.env.VORTEX_LLM_PROVIDER,
    allowRemote: process.env.VORTEX_LLM_ALLOW_REMOTE,
    baseUrl: process.env.VORTEX_LLM_BASE_URL,
    model: process.env.VORTEX_LLM_MODEL,
  };
  const originalFetch = globalThis.fetch;
  let outboundRequests = 0;
  const usageRecords: Array<{ success: boolean; promptTokens: number | null }> = [];
  process.env.VORTEX_LLM_PROVIDER = "openai-compatible";
  process.env.VORTEX_LLM_ALLOW_REMOTE = "true";
  process.env.VORTEX_LLM_BASE_URL = "http://127.0.0.1:8333/v1";
  process.env.VORTEX_LLM_MODEL = "vortex-test-model";
  globalThis.fetch = async () => {
    outboundRequests += 1;
    return new Response("{}", { status: 200 });
  };

  try {
    const { generateModelResponse } = await import("../vortex/model-provider");
    const result = await generateModelResponse(
      [{ role: "user", content: "source excerpt from the workspace" }],
      { containsRepositoryContent: true },
      async (record) => { usageRecords.push(record); },
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /repository content/);
    assert.equal(outboundRequests, 0);
    assert.deepEqual(usageRecords.map(({ success, promptTokens }) => ({ success, promptTokens })), [
      { success: false, promptTokens: null },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      VORTEX_LLM_PROVIDER: oldEnvironment.provider,
      VORTEX_LLM_ALLOW_REMOTE: oldEnvironment.allowRemote,
      VORTEX_LLM_BASE_URL: oldEnvironment.baseUrl,
      VORTEX_LLM_MODEL: oldEnvironment.model,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("overview model usage totals normalize the aggregate query result", async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  try {
    const { normalizeModelUsageTotals } = await import("../vortex/audit-engine");
    assert.deepEqual(normalizeModelUsageTotals({ calls: 3, promptTokens: "210", completionTokens: "42" }), {
      calls: 3,
      promptTokens: 210,
      completionTokens: 42,
    });
    assert.deepEqual(normalizeModelUsageTotals(undefined), { calls: 0, promptTokens: 0, completionTokens: 0 });
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
  }
});
