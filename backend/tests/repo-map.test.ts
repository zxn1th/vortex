import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { WORKSPACE_ROOT } from "../workspace-root";
import { estimateTokens } from "../vortex/token-budget";
import { indexRepoSource, rankRepoMapFiles, renderRepoMap } from "../vortex/repo-map";

const fixturePath = "backend/tests/fixtures/repo-map/signatures.ts";

test("repo map extracts stable signatures, imports, and exported names from the TypeScript fixture", async () => {
  const source = await readFile(path.join(WORKSPACE_ROOT, fixturePath), "utf8");
  const file = await indexRepoSource(fixturePath, source);

  assert.deepEqual(file.imports, ["./mode"]);
  assert.deepEqual(file.exports, ["RunId", "RunOptions", "createDraft", "createRun", "launchRun"]);
  assert.deepEqual(file.symbols.map(({ name, kind, signature, exported, exportNames }) => ({
    name,
    kind,
    signature,
    exported,
    exportNames,
  })), [
    { name: "RunOptions", kind: "interface", signature: "export interface RunOptions", exported: true, exportNames: ["RunOptions"] },
    { name: "RunId", kind: "type", signature: "export type RunId = string;", exported: true, exportNames: ["RunId"] },
    { name: "createRun", kind: "function", signature: "export function createRun(options: RunOptions): RunId", exported: true, exportNames: ["createRun", "launchRun"] },
    { name: "createDraft", kind: "variable", signature: "export const createDraft = (name: string): RunOptions =>", exported: true, exportNames: ["createDraft"] },
  ]);
});

test("repo map cache reuses an unchanged hash and reparses changed content", async () => {
  const first = await indexRepoSource(fixturePath, "export function first() { return 1; }");
  const unchanged = await indexRepoSource(fixturePath, "export function first() { return 1; }");
  const changed = await indexRepoSource(fixturePath, "export function second() { return 2; }");

  assert.strictEqual(unchanged, first);
  assert.notEqual(changed.hash, first.hash);
  assert.deepEqual(changed.symbols.map((symbol) => symbol.name), ["second"]);
});

test("repo map ranking uses import proximity after objective matches", () => {
  const files = [
    { filePath: "backend/vortex/cache-store.ts", hash: "", imports: [], exports: [], symbols: [] },
    { filePath: "backend/vortex/read-cache.ts", hash: "", imports: ["./cache-store"], exports: [], symbols: [] },
    { filePath: "backend/vortex/output-compressor.ts", hash: "", imports: [], exports: [], symbols: [] },
  ];

  const ranked = rankRepoMapFiles(files, {
    objective: "Update backend/vortex/cache-store.ts",
    plan: [],
    acceptanceCriteria: [],
    memoryReferences: [],
  });

  assert.deepEqual(ranked.map((file) => file.filePath), [
    "backend/vortex/cache-store.ts",
    "backend/vortex/read-cache.ts",
    "backend/vortex/output-compressor.ts",
  ]);
});

test("repo map rendering stays within budget and never cuts a signature", () => {
  const file = {
    filePath: "backend/vortex/sample.ts",
    hash: "",
    imports: [],
    exports: ["small", "large"],
    symbols: [
      { name: "small", kind: "function", signature: "export function small(): string", exported: true, exportNames: ["small"], startLine: 1, endLine: 2, startIndex: 0, endIndex: 10 },
      { name: "large", kind: "function", signature: `export function large(${"value: string, ".repeat(30)}): string`, exported: true, exportNames: ["large"], startLine: 4, endLine: 5, startIndex: 20, endIndex: 60 },
    ],
  };
  const rendered = renderRepoMap([file], 45);

  assert.ok(rendered.tokenEstimate <= 45);
  assert.ok(rendered.text.includes("export function small(): string"));
  assert.equal(rendered.text.includes("export function large("), false);
  assert.equal(rendered.tokenEstimate, estimateTokens(rendered.text));
});
