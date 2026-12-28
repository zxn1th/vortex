import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import pg from "pg";

const databaseUrl = process.env.VORTEX_TEST_DATABASE_URL;
const origin = "http://localhost/api/v1";
type Revision = { id: string; digest: string };

function barrier() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

test("PostgreSQL patch approvals stay bound to reviewed revisions", {
  skip: databaseUrl ? false : "Set VORTEX_TEST_DATABASE_URL to a disposable migrated PostgreSQL database.",
}, async (t) => {
  assert.ok(databaseUrl);
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "[::1]", "localhost"].includes(url.hostname));
  assert.match(url.pathname, /^\/vortex_(?:test|m1)(?:_[a-z0-9_]+)?$/);
  const fixtureParent = resolve(".vortex");
  await mkdir(fixtureParent, { recursive: true });
  const root = await mkdtemp(join(fixtureParent, "approval-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const token = randomBytes(24).toString("hex");
  process.env.DATABASE_URL = databaseUrl;
  process.env.VORTEX_WORKSPACE_ROOT = root;
  process.env.VORTEX_OPERATOR_TOKEN = token;

  const { pool } = await import("../db");
  const { POST: clarify } = await import("../http/v1/aegis/clarify/route");
  const { POST: stage } = await import("../http/v1/execution/stage/route");
  const { POST: approve } = await import("../http/v1/aegis/approve/route");
  const { POST: apply } = await import("../http/v1/execution/apply/route");
  const { POST: rollback } = await import("../http/v1/execution/rollback/route");
  t.after(() => pool.end());

  const file = join(root, "fixture.md");
  const original = "Original fixture\nUnaffected line\n";
  await writeFile(file, original);

  async function createRun(clarification = false) {
    const question = clarification
      ? { question: "Explicitly authorize the critical plan?", reason: "Fixture", requiresExplicitApproval: true }
      : null;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO engineering_runs (objective, mode, autonomy_level, status, approval_required, clarification_request)
       VALUES ('Test exact staged approval', 'AUDIT', 'CRITICAL', $1, $2, $3::jsonb) RETURNING id`,
      [clarification ? "blocked" : "plan_ready", clarification, JSON.stringify(question)],
    );
    return rows[0].id;
  }

  function call(handler: (request: Request) => Promise<Response>, body: Record<string, unknown>) {
    return handler(new Request(origin, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  const patch = (replaceBlock: string) => ({ filePath: "fixture.md", operation: "modify", searchBlock: "Original fixture", replaceBlock, rationale: "Review the exact fixture text" });
  const review = (revision?: Revision) => ({ revision_id: revision?.id, revision_digest: revision?.digest });

  async function stagePatch(run_id: string, value: Record<string, unknown>) {
    const response = await call(stage, { run_id, patches: [value] });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).revision as Revision | undefined;
  }

  await t.test("a delayed duplicate clarification cannot approve a later staged deletion", async () => {
    const run_id = await createRun(true);
    // Pause a real route invocation after its SELECT when it reaches the intended UPDATE.
    // Keep the other requests outside this async context so they use normal PostgreSQL I/O.
    const pause = new AsyncLocalStorage<boolean>();
    const reachedUpdate = barrier();
    const resume = barrier();
    const prototype = pg.Client.prototype as unknown as { query(...args: unknown[]): unknown };
    const query = prototype.query;
    const interception = t.mock.method(prototype, "query", function (this: unknown, ...args: unknown[]) {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text;
      if (pause.getStore() && text && /^update\s+"engineering_runs"/i.test(text)) {
        reachedUpdate.release();
        return resume.ready.then(() => Reflect.apply(query, this, args));
      }
      return Reflect.apply(query, this, args);
    });

    const delayed = pause.run(true, () => call(clarify, { run_id, approved: true }));
    try {
      await Promise.race([reachedUpdate.ready, delayed.then(() => assert.fail("Clarification never reached its update"))]);
      assert.equal((await call(clarify, { run_id, approved: true })).status, 200);
      const revision = await stagePatch(run_id, { filePath: "fixture.md", operation: "delete", replaceBlock: "", rationale: "Exercise approval before deletion" });
      resume.release();
      assert.equal((await delayed).status, 409);
      const run = await pool.query<{ human_approved_at: Date | null; status: string }>(
        "SELECT human_approved_at, status FROM engineering_runs WHERE id = $1", [run_id],
      );
      assert.deepEqual(run.rows[0], { human_approved_at: null, status: "patches_staged" });
      assert.equal((await call(apply, { run_id, confirm: true, ...review(revision) })).status, 403);
      assert.equal(await readFile(file, "utf8"), original);
      assert.equal((await call(clarify, { run_id, approved: true })).status, 409);
      assert.equal((await call(approve, { run_id, approved: true, ...review(revision) })).status, 200);
      assert.equal((await call(apply, { run_id, confirm: true, ...review(revision) })).status, 200);
      await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });
      assert.equal((await call(rollback, { run_id, reason: "Restore the approved deletion fixture" })).status, 200);
      assert.equal(await readFile(file, "utf8"), original);
    } finally {
      resume.release();
      await delayed.catch(() => undefined);
      interception.mock.restore();
    }
  });

  await t.test("concurrent restaging invalidates the approval of the previous revision", async (t) => {
    const run_id = await createRun();
    const first = await stagePatch(run_id, patch("Reviewed before restaging"));
    const request = new AsyncLocalStorage<"stage" | "approve">();
    const stageReachedUpdate = barrier();
    const approvalReachedLock = barrier();
    const releaseStage = barrier();
    const prototype = pg.Client.prototype as unknown as { query(...args: unknown[]): unknown };
    const query = prototype.query;
    const interception = t.mock.method(prototype, "query", function (this: unknown, ...args: unknown[]) {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text;
      if (request.getStore() === "stage" && text && /^update\s+"engineering_runs"/i.test(text)) {
        stageReachedUpdate.release();
        return releaseStage.ready.then(() => Reflect.apply(query, this, args));
      }
      if (request.getStore() === "approve" && text?.includes("pg_advisory_xact_lock")) approvalReachedLock.release();
      return Reflect.apply(query, this, args);
    });

    const restage = request.run("stage", () => stagePatch(run_id, patch("Concurrent restaging")));
    let approval: Promise<Response> | undefined;
    try {
      await Promise.race([stageReachedUpdate.ready, restage.then(() => assert.fail("Restage did not reach its update"))]);
      approval = request.run("approve", () => call(approve, { run_id, approved: true, ...review(first) }));
      await Promise.race([approvalReachedLock.ready, approval.then(() => assert.fail("Approval did not request the workspace lock"))]);
      releaseStage.release();
      const second = await restage;
      assert.equal((await approval).status, 409);
      assert.equal((await call(apply, { run_id, confirm: true, ...review(second) })).status, 403);
      assert.equal(await readFile(file, "utf8"), original);
    } finally {
      releaseStage.release();
      await Promise.allSettled([restage, approval]);
      interception.mock.restore();
    }
  });

  await t.test("stage, restage, and replay require exactly the currently reviewed revision", async () => {
    const run_id = await createRun();
    const first = await stagePatch(run_id, patch("Revision A"));
    const second = await stagePatch(run_id, patch("Revision B"));
    assert.equal((await call(approve, { run_id, approved: true, ...review(first) })).status, 409);
    assert.equal((await call(approve, { run_id, approved: true, ...review(second) })).status, 200);
    assert.equal((await call(approve, { run_id, approved: true, ...review(second) })).status, 409);
    assert.equal((await call(apply, { run_id, confirm: true, ...review(first) })).status, 409);
    assert.equal((await call(apply, { run_id, confirm: true, ...review(second) })).status, 200);
    assert.equal(await readFile(file, "utf8"), "Revision B\nUnaffected line\n");
    assert.equal((await call(rollback, { run_id, reason: "Restore the original fixture" })).status, 200);
    assert.equal(await readFile(file, "utf8"), original);
    assert.equal((await call(approve, { run_id, approved: true, ...review(second) })).status, 409);
  });

  await t.test("a content change outside the search block invalidates the approved base", async () => {
    const run_id = await createRun();
    const revision = await stagePatch(run_id, patch("Reviewed text"));
    assert.equal((await call(approve, { run_id, approved: true, ...review(revision) })).status, 200);
    const drifted = "Original fixture\nUnreviewed line\n";
    await writeFile(file, drifted);
    try {
      assert.equal((await call(apply, { run_id, confirm: true, ...review(revision) })).status, 422);
      assert.equal(await readFile(file, "utf8"), drifted);
    } finally {
      await writeFile(file, original);
    }
  });
});
