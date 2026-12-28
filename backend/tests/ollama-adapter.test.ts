import assert from "node:assert/strict";
import { test } from "node:test";

test("legacy local Ollama helper respects num_ctx and returns measured prompt usage", async () => {
  const oldEnvironment = {
    baseUrl: process.env.OLLAMA_BASE_URL,
    model: process.env.OLLAMA_MODEL,
    numCtx: process.env.OLLAMA_NUM_CTX,
  };
  const originalFetch = globalThis.fetch;
  const chatRequests: Array<Record<string, unknown>> = [];
  process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
  process.env.OLLAMA_MODEL = "vortex-test-model";
  process.env.OLLAMA_NUM_CTX = "4096";
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "vortex-test-model" }] }), { status: 200 });
    chatRequests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({
      message: { content: "Local answer." },
      prompt_eval_count: 44,
      eval_count: 5,
      total_duration: 123,
    }), { status: 200 });
  };

  try {
    const { askLocalModel } = await import("../vortex/ollama-adapter");
    const result = await askLocalModel("Summarize the local fixture.");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.promptTokens, 44);
    assert.equal(result.context.promptTokenBudget, 2_048);
    const options = chatRequests[0]?.options as Record<string, unknown> | undefined;
    assert.equal(options?.num_ctx, 4096);
    const requestMessages = chatRequests[0]?.messages as Array<Record<string, unknown>>;
    assert.equal(requestMessages.some((message) => "section" in message), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      OLLAMA_BASE_URL: oldEnvironment.baseUrl,
      OLLAMA_MODEL: oldEnvironment.model,
      OLLAMA_NUM_CTX: oldEnvironment.numCtx,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
