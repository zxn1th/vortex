import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { expandReadRef, rememberFileRead } from "../vortex/read-cache";

test("read cache returns stable session-scoped references for unchanged file content", () => {
  const first = rememberFileRead("session-a", "src/example.ts", "export const value = 1;\n");
  const second = rememberFileRead("session-a", "src/example.ts", "export const value = 1;\n");

  assert.equal(first.unchanged, false);
  assert.equal(second.unchanged, true);
  assert.equal(second.ref, first.ref);
  assert.deepEqual(expandReadRef("session-a", first.ref), {
    filePath: "src/example.ts",
    hash: first.hash,
    content: "export const value = 1;\n",
  });
  assert.equal(expandReadRef("session-b", first.ref), null);
});

test("changed content gets a new reference and remains isolated from the earlier snapshot", () => {
  const first = rememberFileRead("session-change", "src/example.ts", "before\n");
  const changed = rememberFileRead("session-change", "src/example.ts", "after\n");

  assert.notEqual(changed.ref, first.ref);
  assert.equal(changed.hash === first.hash, false);
  assert.equal(expandReadRef("session-change", first.ref)?.content, "before\n");
  assert.equal(expandReadRef("session-change", changed.ref)?.content, "after\n");
});

test("readFile supports ranges, outlines large files, unchanged refs, and explicit expansion", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vortex-read-cache-"));
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  const lines = Array.from({ length: 180 }, (_, index) => `const row${index} = ${index};`);
  lines[60] = "export function target() {";
  lines[61] = "  return 'selected';";
  lines[62] = "}";
  await writeFile(path.join(root, "large.ts"), `${lines.join("\n")}\n`, "utf8");

  try {
    const { readFileTool } = await import("../vortex/dev-tools");
    const outlined = await readFileTool({ filePath: "large.ts" }, "outline-session", root);
    assert.equal(outlined.ok, true);
    assert.equal(outlined.data?.outline, true);
    assert.equal(outlined.data?.lineCount, 181);
    assert.ok(outlined.data?.content.includes("export function target()"));
    assert.match(outlined.data?.content ?? "", /elided - request readFile with startLine\/endLine/);
    assert.equal(outlined.data?.content.includes("const row100 = 100;"), false);

    const repeated = await readFileTool({ filePath: "large.ts" }, "outline-session", root);
    assert.equal(repeated.ok, true);
    assert.equal(repeated.data?.unchanged, true);
    assert.equal(repeated.data?.ref, outlined.data?.ref);

    const range = await readFileTool({ expandRef: String(outlined.data?.ref), startLine: 61, endLine: 63 }, "outline-session", root);
    assert.equal(range.ok, true);
    assert.equal(range.data?.content, "export function target() {\n  return 'selected';\n}");
    assert.equal(range.data?.startLine, 61);
    assert.equal(range.data?.endLine, 63);
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
    await rm(root, { recursive: true, force: true });
  }
});
