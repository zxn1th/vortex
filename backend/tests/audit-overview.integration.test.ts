import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

const databaseUrl = process.env.VORTEX_TEST_DATABASE_URL;

test("PostgreSQL overview remains available after model usage and legacy audit rows", {
  skip: databaseUrl ? false : "Set VORTEX_TEST_DATABASE_URL to a disposable migrated PostgreSQL database.",
}, async (t) => {
  assert.ok(databaseUrl);
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "[::1]", "localhost"].includes(url.hostname));
  assert.match(url.pathname, /^\/vortex_(?:test|m1)(?:_[a-z0-9_]+)?$/);
  process.env.DATABASE_URL = databaseUrl;
  const authorization = `Bearer ${randomBytes(24).toString("hex")}`;
  process.env.VORTEX_OPERATOR_TOKEN = authorization.slice(7);
  process.env.VORTEX_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
  process.env.OLLAMA_MODEL = "vortex-fixture";
  process.env.VORTEX_LLM_ALLOW_REMOTE = "false";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const endpoint = input instanceof Request ? input.url : String(input);
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:11434\/api\/(tags|chat)$/);
    if (endpoint.endsWith("/tags")) return Response.json({ models: [{ name: "vortex-fixture" }] });
    return Response.json({ message: { content: "OK" }, prompt_eval_count: 37, eval_count: 9 });
  });

  const { pool } = await import("../db");
  const usageFixtureLock = await pool.connect();
  await usageFixtureLock.query("select pg_advisory_lock(123451, 1)");
  t.after(async () => {
    usageFixtureLock.release(true);
    await pool.end();
  });
  const { appendAuditEvent } = await import("../vortex/audit-engine");
  const { GET } = await import("../http/v1/overview/route");
  const { POST } = await import("../http/v1/console/route");

  async function readUsage() {
    const overview: (request: Request) => Promise<Response> = GET;
    const response = await overview(new Request("http://localhost/api/v1/overview", { headers: { authorization } }));
    assert.equal(response.status, 200);
    return (await response.json()).metrics.modelUsage;
  }

  await t.test("a successful model request records usable counters", async () => {
    const before = await readUsage();
    const response = await POST(new Request("http://localhost/api/v1/console", {
      method: "POST",
      body: JSON.stringify({ message: "Report OK for the overview regression." }),
      headers: { authorization, "Content-Type": "application/json" },
    }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).promptTokens, 37);
    assert.deepEqual(await readUsage(), {
      calls: before.calls + 1,
      promptTokens: before.promptTokens + 37,
      completionTokens: before.completionTokens + 9,
      totalTokens: before.totalTokens + 46,
    });
  });

  await t.test("legacy values and missing counters are safe and audit data is preserved", async () => {
    const before = await readUsage();
    const [missing, malformed, valid, unrelated] = await Promise.all([
      appendAuditEvent({ category: "model.usage", message: "Missing usage fixture" }),
      appendAuditEvent({ category: "model.usage", message: "Malformed usage fixture", payload: {
        promptTokens: "fixture-credential", completionTokens: -3, authorization: "fixture-secret",
      } }),
      appendAuditEvent({ category: "model.usage", message: "Numeric usage fixture", payload: {
        promptTokens: 0, completionTokens: 5, apiToken: 12345,
      } }),
      appendAuditEvent({ category: "other.usage", message: "Other category fixture", payload: { promptTokens: 5 } }),
    ]);

    const historical = [
      { promptTokens: "[REDACTED]", completionTokens: "[REDACTED]" },
      { promptTokens: "oops", completionTokens: { count: 5 } },
      { promptTokens: "9999999999999999999999999999999999", completionTokens: 9_007_199_254_740_992 },
      { promptTokens: "7", completionTokens: 3 },
    ];
    const result = await pool.query(
      `insert into audit_events (category, message, payload)
       select 'model.usage', 'Historical usage fixture', value from jsonb_array_elements($1::jsonb) returning id`,
      [JSON.stringify(historical)],
    );
    assert.deepEqual(await readUsage(), {
      calls: before.calls + 7,
      promptTokens: before.promptTokens + 7,
      completionTokens: before.completionTokens + 8,
      totalTokens: before.totalTokens + 15,
    });
    assert.deepEqual(missing.payload, {});
    assert.deepEqual(malformed.payload, {
      promptTokens: "[REDACTED]", completionTokens: "[REDACTED]", authorization: "[REDACTED]",
    });
    assert.deepEqual(valid.payload, { promptTokens: 0, completionTokens: 5, apiToken: "[REDACTED]" });
    assert.deepEqual(unrelated.payload, { promptTokens: "[REDACTED]" });
    const stored = await pool.query("select payload from audit_events where id = any($1::int[]) order by id", [result.rows.map(({ id }) => id)]);
    assert.deepEqual(stored.rows.map(({ payload }) => payload), historical);
  });
});
