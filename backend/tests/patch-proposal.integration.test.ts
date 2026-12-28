import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { estimateTokens } from "../vortex/token-budget";

const databaseUrl = process.env.VORTEX_TEST_DATABASE_URL;

test("PostgreSQL patch proposals respect the configured Ollama context", {
  skip: databaseUrl ? false : "Set VORTEX_TEST_DATABASE_URL to a disposable migrated PostgreSQL database.",
}, async (t) => {
  assert.ok(databaseUrl);
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "[::1]", "localhost"].includes(url.hostname));
  assert.match(url.pathname, /^\/vortex_test(?:_[a-z0-9_]+)?$/);
  const fixtureDirectory = path.resolve(".vortex");
  await mkdir(fixtureDirectory, { recursive: true });
  const root = await mkdtemp(path.join(fixtureDirectory, "proposal-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const credential = randomBytes(24).toString("hex");
  process.env.DATABASE_URL = databaseUrl;
  process.env.VORTEX_WORKSPACE_ROOT = root;
  process.env.VORTEX_OPERATOR_TOKEN = credential;
  process.env.VORTEX_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
  process.env.OLLAMA_MODEL = "vortex-fixture";
  process.env.OLLAMA_NUM_CTX = "4096";
  process.env.VORTEX_LLM_ALLOW_REMOTE = "false";
  process.env.VORTEX_EMBEDDING_MODEL = "";

  const file = path.join(root, "README.md");
  const visible = "# Proposal acceptance fixture";
  const hidden = "Omitted fixture line at end of source";
  const original = `${visible}\n${"Material supporting the objective.\n".repeat(230)}${hidden}\n`;
  await writeFile(file, original);

  const { pool } = await import("../db");
  // The overview regression also measures deltas in the global model-usage totals.
  const usageFixtureLock = await pool.connect();
  await usageFixtureLock.query("select pg_advisory_lock(123451, 1)");
  t.after(async () => {
    usageFixtureLock.release(true);
    await pool.end();
  });
  const { POST } = await import("../http/v1/execution/propose/route");
  const acceptance = "The first heading must read Verified fixture.";
  const constraint = "Keep the rest of the file intact.";
  const { rows: [run] } = await pool.query<{ id: string }>(
    `insert into engineering_runs (objective, mode, autonomy_level, input, technical_plan, acceptance_criteria)
     values ($1, 'EXISTING', 'ASSISTED', $2, $3, $4) returning id`,
    ["Update the first heading of README.md", JSON.stringify({ constraints: [constraint] }),
      JSON.stringify([{ title: "Long optional plan", detail: "Optional notes. ".repeat(700), status: "pending" }]), JSON.stringify([acceptance])],
  );

  const calls: Array<{ options: { num_ctx: number }; messages: Array<{ role: string; content: string }> }> = [];
  let providerRequests = 0;
  let searchBlock = visible;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    providerRequests += 1;
    const endpoint = input instanceof Request ? input.url : String(input);
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:11434\/api\/(tags|chat)$/);
    if (endpoint.endsWith("/tags")) return Response.json({ models: [{ name: "vortex-fixture" }] });
    calls.push(JSON.parse(String(init?.body)));
    return Response.json({ message: { content: JSON.stringify({
      summary: "Update the fixture heading.",
      patches: [{ filePath: "README.md", operation: "modify", searchBlock,
        replaceBlock: "# Verified fixture", rationale: "Meet the recorded heading criterion." }],
    }) } });
  });

  const propose = () => POST(new Request("http://localhost/api/v1/execution/propose", {
    method: "POST",
    body: JSON.stringify({ run_id: run.id }),
    headers: { authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
  }));

  await t.test("fits the objective, criteria, policy and ranked source at 4,096 tokens", async () => {
    const response = await propose();
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.staged, false);
    assert.equal(result.applied, false);
    assert.equal(calls.length, 1);
    const { messages, options } = calls[0];
    const system = messages.filter(({ role }) => role === "system").map(({ content }) => content).join("\n");
    const evidence = messages.filter(({ role }) => role === "user").map(({ content }) => content).join("\n");
    assert.equal(options.num_ctx, 4096);
    assert.ok(estimateTokens(messages.map(({ content }) => content).join("\n\n")) <= 2048);
    assert.match(system, /16 permanent engineering directives/);
    assert.match(system, /searchBlock/);
    assert.ok(evidence.includes(acceptance));
    assert.ok(evidence.includes(constraint));
    assert.ok(evidence.includes(visible));
    assert.ok(!evidence.includes(hidden));
  });

  await t.test("rejects a search block outside the supplied source excerpt", async () => {
    searchBlock = hidden;
    const response = await propose();
    assert.equal(response.status, 422);
    assert.match((await response.json()).errors.join("\n"), /searchBlock.*reviewed sample/i);
  });

  await t.test("reports insufficient capacity before invoking the provider", async () => {
    const before = providerRequests;
    process.env.OLLAMA_NUM_CTX = "2300";
    const response = await propose();
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /proposal.*(?:context|token)/i);
    assert.equal(providerRequests, before);
  });

  await t.test("keeps repository proposals and their memory lookup off remote endpoints", async () => {
    process.env.VORTEX_LLM_PROVIDER = "openai-compatible";
    process.env.VORTEX_LLM_ALLOW_REMOTE = "true";
    process.env.VORTEX_LLM_BASE_URL = "https://provider.example.test";
    process.env.VORTEX_EMBEDDING_MODEL = "vortex-embedding-fixture";
    const providerFetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
    try {
      const response = await propose();
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /Remote model calls are disabled/);
      assert.equal(providerFetch.mock.callCount(), 0);
    } finally {
      providerFetch.mock.restore();
    }
  });

  assert.equal(await readFile(file, "utf8"), original);
  const { rows: [stored] } = await pool.query("select staged_patches, snapshot_id from engineering_runs where id = $1", [run.id]);
  assert.deepEqual(stored, { staged_patches: [], snapshot_id: null });
});
