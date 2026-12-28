import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  applyPatches,
  auditSnapshotIntegrity,
  ExecutionBoundaryError,
  PROTECTED_NAMES,
  previewPatches,
  readSnapshotManifest,
  readWorkspaceFile,
  resolveSafeWorkspacePath,
  rollbackSnapshot,
} from "../vortex/execution-engine";

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-exec-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "app.ts"), "export const a = 1;\nexport const b = 2;\n");
  await writeFile(path.join(root, ".env"), "SECRET=1\n");
  return root;
}

test("protected names include credential files, lockfile, constitution and security module", () => {
  for (const name of [".env", ".env.local", ".env.production", ".env.example", "id_rsa", "id_ed25519", "package-lock.json", "constitution.ts", "security.ts"]) {
    assert.ok(PROTECTED_NAMES.has(name), `${name} should be protected`);
  }
});

test("resolveSafeWorkspacePath rejects traversal, absolute paths, and protected targets", async () => {
  const root = await workspace();
  assert.throws(() => resolveSafeWorkspacePath("../outside.ts", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("/etc/passwd", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath(".env", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("src/lib/vortex/security.ts", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("node_modules/x/index.js", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath(".vortex/snapshots/x", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("skills/vortex-grounding/SKILL.md", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("SKILLS/vortex-grounding/SKILL.md", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("prompts/react-system-prompt.md", root), ExecutionBoundaryError);
  assert.throws(() => resolveSafeWorkspacePath("PROMPTS/react-system-prompt.md", root), ExecutionBoundaryError);
  assert.equal(resolveSafeWorkspacePath("src/app.ts", root).relativePath, "src/app.ts");
});

test("resolveSafeWorkspacePath protects a configured nested skills directory", async () => {
  const root = await workspace();
  const originalSkillsDirectory = process.env.VORTEX_SKILLS_DIR;
  process.env.VORTEX_SKILLS_DIR = "private/agent-skills";
  try {
    assert.throws(() => resolveSafeWorkspacePath("private/agent-skills/custom/SKILL.md", root), ExecutionBoundaryError);
    assert.throws(() => resolveSafeWorkspacePath("PRIVATE/AGENT-SKILLS/custom/SKILL.md", root), ExecutionBoundaryError);
    assert.equal(resolveSafeWorkspacePath("private/other/example.ts", root).relativePath, "private/other/example.ts");
  } finally {
    if (originalSkillsDirectory === undefined) delete process.env.VORTEX_SKILLS_DIR;
    else process.env.VORTEX_SKILLS_DIR = originalSkillsDirectory;
  }
});

test("readWorkspaceFile reads inside the jail and refuses protected files", async () => {
  const root = await workspace();
  const file = await readWorkspaceFile("src/app.ts", root);
  assert.equal(file.lines, 3);
  assert.match(file.content, /export const a/);
  await assert.rejects(readWorkspaceFile(".env", root), ExecutionBoundaryError);
  await assert.rejects(readWorkspaceFile("skills/vortex-grounding/SKILL.md"), ExecutionBoundaryError);
  await assert.rejects(readWorkspaceFile("src/missing.ts", root), ExecutionBoundaryError);
});

test("protected route and sandbox names reject case variants in reads, previews and applies", async (t) => {
  const root = await workspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const canonical = "backend/http/v1/aegis/approve/route.ts";
  const variant = "BACKEND/http/V1/aegis/APPROVE/route.ts";
  await mkdir(path.dirname(path.join(root, canonical)), { recursive: true });
  await writeFile(path.join(root, canonical), "protected fixture\n");
  const alias = await stat(path.join(root, variant)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (alias) assert.equal(alias.ino, (await stat(path.join(root, canonical))).ino);

  await t.test("reads", async () => {
    await assert.rejects(readWorkspaceFile(variant, root), /protected/);
    assert.throws(() => resolveSafeWorkspacePath("dOcKeRfIlE.sAnDbOx", root), /protected/);
  });
  await t.test("previews", async () => {
    const [preview] = await previewPatches([
      { filePath: variant, operation: "create", replaceBlock: "new content\n", rationale: "protected route fixture" },
    ], root);
    assert.equal(preview.ok, false);
    assert.match(preview.error ?? "", /protected/);
  });
  await t.test("applies", async () => {
    await assert.rejects(applyPatches([
      { filePath: variant, operation: "modify", searchBlock: "protected fixture", replaceBlock: "new content", rationale: "protected route fixture" },
    ], { root }), /protected/);
    assert.equal(await readFile(path.join(root, canonical), "utf8"), "protected fixture\n");
  });
  await t.test("M1 operator and workflow controls", () => {
    for (const file of [
      "backend/vortex/patch-workflow.ts", "backend/vortex/run-revision.ts", "backend/vortex/legacy-execution.ts",
      "backend/http/v1/operator/session/route.ts", "frontend/src/app/api/v1/operator/session/route.ts",
      "backend/http/v1/execution/file/route.ts", "frontend/src/app/api/v1/chat/stream/route.ts",
    ]) {
      assert.throws(() => resolveSafeWorkspacePath(file.toUpperCase(), root), /protected/);
    }
  });
});

test("protected data cannot be read or changed through a hard-link alias", async (t) => {
  const root = await workspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const filePath = "src/linked.ts";
  await link(path.join(root, ".env"), path.join(root, filePath));
  const patch = { filePath, operation: "modify" as const, searchBlock: "SECRET=1", replaceBlock: "SECRET=2", rationale: "hard link boundary fixture" };
  await assert.rejects(readWorkspaceFile(filePath, root), /hard.link/i);
  const [preview] = await previewPatches([patch], root);
  assert.equal(preview.ok, false);
  assert.match(preview.error ?? "", /hard.link/i);
  await assert.rejects(applyPatches([patch], { root }), /hard.link/i);
  assert.equal(await readFile(path.join(root, ".env"), "utf8"), "SECRET=1\n");
});

test("an existing file cannot receive two patches through case aliases", async (t) => {
  const root = await workspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = "src/app.ts";
  const alias = "SRC/APP.TS";
  const aliasInfo = await stat(path.join(root, alias)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!aliasInfo) return t.skip("This filesystem does not resolve the case alias.");
  const originalInfo = await stat(path.join(root, original));
  assert.equal(aliasInfo.dev, originalInfo.dev);
  assert.equal(aliasInfo.ino, originalInfo.ino);
  const patches = [original, alias].map((filePath) => ({
    filePath, operation: "modify" as const, searchBlock: "a = 1", replaceBlock: "a = 2", rationale: "case alias batch fixture",
  }));
  const previews = await previewPatches(patches, root);
  assert.equal(previews[0].ok, true);
  assert.match(previews[1].error ?? "", /only one patch per file/);
  await assert.rejects(applyPatches(patches, { root }), /only one patch per file/);
  assert.match(await readFile(path.join(root, original), "utf8"), /a = 1/);
});

test("workspace text reads preserve UTF-8 BOMs and reject malformed bytes", async (t) => {
  const root = await workspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "src/bom.ts"), "\uFEFFexport {};\n");
  assert.equal((await readWorkspaceFile("src/bom.ts", root)).content, "\uFEFFexport {};\n");
  await writeFile(path.join(root, "src/invalid.ts"), Buffer.from([0xc3, 0x28]));
  await assert.rejects(readWorkspaceFile("src/invalid.ts", root), /UTF-8/);
  const [preview] = await previewPatches([
    { filePath: "src/invalid.ts", operation: "modify", searchBlock: "(", replaceBlock: ")", rationale: "invalid UTF-8 fixture" },
  ], root);
  assert.equal(preview.ok, false);
  assert.match(preview.error ?? "", /UTF-8/);
});

test("previewPatches validates unique search blocks and produces diffs without writing", async () => {
  const root = await workspace();
  const previews = await previewPatches(
    [
      { filePath: "src/app.ts", operation: "modify", searchBlock: "export const a = 1;", replaceBlock: "export const a = 10;", rationale: "bump constant for test" },
      { filePath: "src/app.ts", operation: "modify", searchBlock: "export const", replaceBlock: "x", rationale: "duplicate file in batch" },
      { filePath: "src/new.ts", operation: "create", replaceBlock: "export const c = 3;\n", rationale: "create new module" },
      { filePath: "src/app.ts", operation: "modify", searchBlock: "nope", replaceBlock: "x", rationale: "missing search block" },
    ],
    root,
  );
  assert.equal(previews[0].ok, true);
  assert.equal(previews[0].addedLines, 1);
  assert.equal(previews[0].removedLines, 1);
  assert.equal(previews[1].ok, false);
  assert.equal(previews[2].ok, true);
  assert.equal(previews[3].ok, false);
  assert.match(previews[3].error ?? "", /not found/);
  assert.equal(await readFile(path.join(root, "src", "app.ts"), "utf8"), "export const a = 1;\nexport const b = 2;\n");
  await assert.rejects(stat(path.join(root, "src", "new.ts")));
});

test("applyPatches is atomic, snapshots originals, and rollbackSnapshot restores them", async () => {
  const root = await workspace();
  await assert.rejects(
    applyPatches(
      [
        { filePath: "src/app.ts", operation: "modify", searchBlock: "export const a = 1;", replaceBlock: "export const a = 10;", rationale: "valid change" },
        { filePath: "src/app.ts.exe", operation: "create", replaceBlock: "x", rationale: "disallowed extension" },
      ],
      { root },
    ),
    ExecutionBoundaryError,
  );
  assert.equal(await readFile(path.join(root, "src", "app.ts"), "utf8"), "export const a = 1;\nexport const b = 2;\n");

  const result = await applyPatches(
    [
      { filePath: "src/app.ts", operation: "modify", searchBlock: "export const a = 1;", replaceBlock: "export const a = 10;", rationale: "bump constant" },
      { filePath: "src/new.ts", operation: "create", replaceBlock: "export const c = 3;\n", rationale: "create module" },
    ],
    { root, runId: "test-run" },
  );
  assert.deepEqual(result.modifiedFiles, ["src/app.ts", "src/new.ts"]);
  assert.equal(await readFile(path.join(root, "src", "app.ts"), "utf8"), "export const a = 10;\nexport const b = 2;\n");
  assert.equal(await readFile(path.join(root, "src", "new.ts"), "utf8"), "export const c = 3;\n");

  const manifest = await readSnapshotManifest(result.snapshotId, root);
  assert.equal(manifest.runId, "test-run");
  assert.equal(manifest.files.length, 2);
  const integrity = await auditSnapshotIntegrity(result.snapshotId, root);
  assert.equal(integrity.ok, true);
  assert.equal(integrity.deletionsPerformed, 0);

  const rollback = await rollbackSnapshot(result.snapshotId, root);
  assert.deepEqual(rollback.restoredFiles, ["src/app.ts"]);
  assert.deepEqual(rollback.removedFiles, ["src/new.ts"]);
  assert.equal(await readFile(path.join(root, "src", "app.ts"), "utf8"), "export const a = 1;\nexport const b = 2;\n");
  await assert.rejects(stat(path.join(root, "src", "new.ts")));

  const again = await rollbackSnapshot(result.snapshotId, root);
  assert.equal(again.alreadyRolledBack, true);
});
