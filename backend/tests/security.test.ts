import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { redactSensitiveText, scanSource, scanWorkspaceSecurity } from "../vortex/security";

// Tokens are assembled at runtime so this test file never contains a literal secret-shaped string.
const fakeGithubToken = ["ghp", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].join("_");
const evalCall = ["ev", "al(userInput)"].join("");
const execCall = ["ex", "ec(`ls ${dir}`)"].join("");
const fixture = (...parts: string[]) => parts.join("");
const bt = "`";
const interp = "${" + "id}";

test("redactSensitiveText masks provider tokens and key assignments", () => {
  const text = `token=${fakeGithubToken} and api_key: supersecretvalue123`;
  const redacted = redactSensitiveText(text);
  assert.ok(!redacted.includes(fakeGithubToken));
  assert.ok(!redacted.includes("supersecretvalue123"));
  assert.ok(redacted.includes("[REDACTED]"));
});

test("scanSource flags hardcoded secrets, unsafe execution, and raw SQL interpolation", () => {
  const source = [
    fixture("const tok", "en = \"", fakeGithubToken, "\";"),
    fixture("const pass", "word = \"hunter2hunter2hunter2\";"),
    `const output = ${execCall};`,
    `const value = ${evalCall};`,
    fixture("const fn = new Fun", "ction('return 1');"),
    fixture("spawn('sh', ['-c', cmd], { sh", "ell: true });"),
    fixture("await db.exe", "cute(", bt, "select * from users where id = ", interp, bt, ");"),
    fixture("const q = ", bt, "SEL", "ECT * FROM t WHERE id = ", interp, bt, ";"),
    fixture("sql.r", "aw('select ' + column);"),
  ].join("\n");

  const findings = scanSource("example.ts", source);
  const rules = new Set(findings.map((finding) => finding.rule));
  assert.ok(rules.has("hardcoded-secret"));
  assert.ok(rules.has("unsafe-exec:child_process.exec"));
  assert.ok(rules.has("unsafe-exec:eval"));
  assert.ok(rules.has("unsafe-exec:new-Function"));
  assert.ok(rules.has("unsafe-exec:shell-true"));
  assert.ok(rules.has("raw-sql:execute-template-literal"));
  assert.ok(rules.has("raw-sql:untagged-statement-interpolation"));
  assert.ok(rules.has("raw-sql:sql.raw-interpolation"));
  assert.equal(findings.find((finding) => finding.rule === "hardcoded-secret")?.line, 1);
});

test("scanSource does not flag safe patterns", () => {
  const source = [
    'const token = process.env.GITHUB_TOKEN;',
    'execFile("git", ["status"], { timeout: 1000 }, cb);',
    "const match = /from\\s+(\\w+)/.exec(statement);",
    "await db.execute(sql`select 1`);",
    fixture("// ev", "al(dangerous) inside a comment is ignored"),
    "const password: string = form.password;",
  ].join("\n");
  assert.deepEqual(scanSource("safe.ts", source), []);
});

test("scanWorkspaceSecurity walks a workspace, skips node_modules, and reports exit codes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-scan-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "dep"), { recursive: true });
  await writeFile(path.join(root, "src", "clean.ts"), 'export const safe = process.env.SAFE;\n');
  await writeFile(path.join(root, "node_modules", "dep", "index.js"), `module.exports = ${evalCall};\n`);

  const clean = await scanWorkspaceSecurity({ root });
  assert.equal(clean.ok, true);
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.findingsCount, 0);
  assert.equal(clean.filesScanned, 1);
  assert.ok(clean.durationMs >= 0);

  await writeFile(path.join(root, "src", "dirty.ts"), `export const run = () => ${evalCall};\n`);
  const dirty = await scanWorkspaceSecurity({ root });
  assert.equal(dirty.ok, false);
  assert.equal(dirty.exitCode, 1);
  assert.deepEqual(dirty.findings, [{ file: "src/dirty.ts", rule: "unsafe-exec:eval", line: 1 }]);
});
