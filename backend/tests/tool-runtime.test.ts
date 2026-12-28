import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { SafeAction } from "../vortex/tool-runtime";

test("verification refuses host mode and never falls back when Docker is unavailable", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-tool-runtime-"));
  await writeFile(path.join(root, "README.md"), "Sandbox fixture\n");
  const previousEnv = {
    NODE_ENV: process.env.NODE_ENV,
    VORTEX_WORKSPACE_ROOT: process.env.VORTEX_WORKSPACE_ROOT,
    VORTEX_SANDBOX_RUNTIME: process.env.VORTEX_SANDBOX_RUNTIME,
    VORTEX_SANDBOX_IMAGE: process.env.VORTEX_SANDBOX_IMAGE,
  };
  process.env.VORTEX_WORKSPACE_ROOT = root;
  process.env.VORTEX_SANDBOX_IMAGE = "vortex-sandbox:test";
  const invocations: Array<{ executable: string; args: string[] }> = [];
  const executor = t.mock.method(childProcess, "execFile", (
    executable: string,
    args: string[],
    _options: childProcess.ExecFileOptions,
    callback: (error: Error, stdout: string, stderr: string) => void,
  ) => {
    invocations.push({ executable, args });
    callback(Object.assign(new Error("Fixture subprocess unavailable"), { code: "ENOENT" }), "", "");
  });
  syncBuiltinESMExports();
  t.after(async () => {
    executor.mock.restore();
    syncBuiltinESMExports();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const { runSafeAction } = await import("../vortex/tool-runtime");
  const actions: SafeAction[] = ["typecheck", "lint", "unit-tests", "production-build", "browser-tests", "repo-status"];

  await t.test("no verifier subprocess starts in host mode", async () => {
    process.env.VORTEX_SANDBOX_RUNTIME = "host";
    for (const nodeEnv of ["production", "development"] as const) {
      Object.assign(process.env, { NODE_ENV: nodeEnv });
      const results = await Promise.all(actions.map((action) => runSafeAction(action)));
      assert.deepEqual(invocations.map(({ executable }) => executable), [], nodeEnv);
      for (const result of results) {
        assert.equal(result.ok, false);
        assert.match(result.stderr, /requires VORTEX_SANDBOX_RUNTIME=docker/);
      }
    }
  });

  await t.test("a failed Docker launch results in a failed action", async () => {
    invocations.length = 0;
    process.env.VORTEX_SANDBOX_RUNTIME = "docker";
    const result = await runSafeAction("typecheck");
    assert.equal(result.ok, false);
    assert.deepEqual(invocations.map(({ executable }) => executable), ["docker"]);
    assert.ok(invocations[0].args.includes("--network=none"));
    assert.ok(invocations[0].args.includes("--read-only"));
    assert.ok(invocations[0].args.includes("/tmp:rw,noexec,nosuid,size=2g,mode=1777"));
  });

  await t.test("repository status uses a fixed read-only Git command in Docker mode", async () => {
    invocations.length = 0;
    process.env.VORTEX_SANDBOX_RUNTIME = "docker";
    await runSafeAction("repo-status");
    assert.deepEqual(invocations.map(({ executable }) => executable), ["git"]);
    assert.ok(invocations[0].args.includes("--no-optional-locks"));
    assert.ok(invocations[0].args.includes("core.fsmonitor=false"));
    assert.ok(invocations[0].args.includes("core.hooksPath=/dev/null"));
  });
});
