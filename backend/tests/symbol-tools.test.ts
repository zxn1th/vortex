import assert from "node:assert/strict";
import { test } from "node:test";
import { findSymbol, readSymbol } from "../vortex/symbol-tools";

const fixturePath = "backend/tests/fixtures/repo-map/signatures.ts";

test("readSymbol returns only the requested declaration body", async () => {
  const result = await readSymbol({ filePath: fixturePath, name: "createRun" });

  assert.equal(result.ok, true);
  assert.match(result.data?.content ?? "", /function createRun\(options: RunOptions\): RunId/);
  assert.equal(result.data?.content.includes("createDraft"), false);
  assert.equal(result.data?.content.includes("interface RunOptions"), false);
});

test("findSymbol returns the matching fixture symbol and its signature", async () => {
  const result = await findSymbol({ name: "createDraft" });

  assert.equal(result.ok, true);
  assert.ok((result.data?.tokenEstimate ?? 0) <= 800);
  assert.ok(result.data?.symbols.some((symbol) => symbol.filePath === fixturePath && symbol.name === "createDraft"));
});

test("readSymbol rejects workspace traversal through the existing jail", async () => {
  const result = await readSymbol({ filePath: "../package.json", name: "anything" });

  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /traversal|relative/i);
});
