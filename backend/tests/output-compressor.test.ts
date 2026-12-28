import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compressToolOutput } from "../vortex/output-compressor";
import { estimateTokens } from "../vortex/token-budget";

const fixtureDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/output-compressor");

test("output compression strips ANSI, redacts secrets, and counts repeated lines", () => {
  const fakeApiKey = ["supersecret", "value123456"].join("");
  const output = compressToolOutput(
    `\u001b[31mrepeat\u001b[0m\nrepeat\nOPENAI_API_KEY=${fakeApiKey}\nfinished`,
    { maxTokens: 200 },
  );

  assert.equal(output.text.includes("\u001b"), false);
  assert.ok(output.text.includes("repeat [repeated 2 times]"));
  assert.ok(output.text.includes("OPENAI_API_KEY=[REDACTED]"));
  assert.equal(output.text.includes(fakeApiKey), false);
});

test("typecheck, lint, and test output keeps diagnostics and the final summary", () => {
  const output = compressToolOutput(
    [
      "unrelated setup output",
      "backend/example.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.",
      "still unrelated output",
      "ℹ tests 4",
      "ℹ pass 3",
      "ℹ fail 1",
    ].join("\n"),
    { command: "npm test", exitCode: 1, maxTokens: 80 },
  );

  assert.ok(output.text.includes("error TS2322"));
  assert.ok(output.text.includes("ℹ tests 4"));
  assert.ok(output.text.includes("ℹ fail 1"));
  assert.equal(output.text.includes("unrelated setup output"), false);
  assert.ok(output.estimatedTokens <= 80);
});

test("golden compiler, linter, and Node test failures retain diagnostics and summary lines", async () => {
  const [tsc, eslint, nodeTest] = await Promise.all([
    readFile(path.join(fixtureDirectory, "tsc-error.txt"), "utf8"),
    readFile(path.join(fixtureDirectory, "eslint-error.txt"), "utf8"),
    readFile(path.join(fixtureDirectory, "node-test-error.txt"), "utf8"),
  ]);
  const compressedTsc = compressToolOutput(tsc, { command: "tsc", exitCode: 2, maxTokens: 200 });
  const compressedEslint = compressToolOutput(eslint, { command: "eslint", exitCode: 1, maxTokens: 200 });
  const compressedNodeTest = compressToolOutput(nodeTest, { command: "node --test", exitCode: 1, maxTokens: 200 });

  assert.match(compressedTsc.text, /error TS2322/);
  assert.match(compressedEslint.text, /eval can be harmful/);
  assert.match(compressedEslint.text, /1 problem \(1 error, 0 warnings\)/);
  assert.match(compressedNodeTest.text, /golden fixture failure/);
  assert.match(compressedNodeTest.text, /ℹ tests 1/);
  assert.match(compressedNodeTest.text, /ℹ fail 1/);
  assert.ok([compressedTsc, compressedEslint, compressedNodeTest].every((result) => result.estimatedTokens <= 200));
  assert.equal(estimateTokens(nodeTest), 39);
  assert.equal(compressedNodeTest.estimatedTokens, 21);
  assert.ok(compressedNodeTest.estimatedTokens < estimateTokens(nodeTest), "the test-runner summary is smaller than its raw failure report");
});

test("passing test-runner output compresses to a smaller summary without changing the pass count", async () => {
  const raw = await readFile(path.join(fixtureDirectory, "node-test-success.txt"), "utf8");
  const compressed = compressToolOutput(raw, { command: "npm test", exitCode: 0, maxTokens: 200 });

  assert.match(compressed.text, /ℹ tests 38/);
  assert.match(compressed.text, /ℹ pass 38/);
  assert.match(compressed.text, /ℹ fail 0/);
  assert.equal(estimateTokens(raw), 902);
  assert.equal(compressed.estimatedTokens, 8);
  assert.ok(compressed.estimatedTokens < estimateTokens(raw));
  assert.equal(compressed.text.includes("compressContext merges all system messages"), false);
});

test("ordinary output keeps its head and tail with an explicit range hint", () => {
  const output = compressToolOutput(
    Array.from({ length: 100 }, (_, index) => `line ${index}`).join("\n"),
    { maxTokens: 45 },
  );

  assert.ok(output.text.includes("line 0"));
  assert.ok(output.text.includes("line 99"));
  assert.match(output.text, /\[\d+ lines elided - request a range with readFile\]/);
  assert.ok(output.estimatedTokens <= 45);
});

test("fenced code blocks are kept whole or omitted whole when output is compressed", () => {
  const source = [
    "before",
    "```ts",
    ...Array.from({ length: 60 }, (_, index) => `const value${index} = ${index};`),
    "```",
    "after",
  ].join("\n");
  const output = compressToolOutput(source, { maxTokens: 30 });
  const fenceCount = output.text.match(/```/g)?.length ?? 0;

  assert.equal(fenceCount % 2, 0);
  assert.ok(output.estimatedTokens <= 30);
});

test("very small budgets still return an elision marker without exceeding the budget", () => {
  const output = compressToolOutput("first line\nsecond line", { maxTokens: 1 });
  assert.equal(output.text, "…");
  assert.equal(output.estimatedTokens, 1);
});
