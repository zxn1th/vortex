import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { routeToDepartment } from "../vortex/departments";
import { buildSkillPromptContext, getSkillCatalog, loadDepartmentSkills, useSkill, useSkillSchema, type LoadedSkill } from "../vortex/skills-engine";
import { readWorkspaceFile } from "../vortex/execution-engine";
import { estimateTokens } from "../vortex/token-budget";

async function writeSkill(root: string, folder: string, name = folder, body = "A short skill body.", description = "Fixture skill for tests.") {
  const directory = path.join(root, "skills", folder);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`, "utf8");
  return directory;
}

test("the catalog contains skill metadata while protected skill bodies stay out of the prompt", async () => {
  const catalog = await getSkillCatalog();
  const prompt = buildSkillPromptContext(catalog);

  assert.equal(catalog.length, 5);
  assert.ok(catalog.every((skill) => skill.name && skill.description));
  assert.match(prompt.skillCatalog, /vortex-grounding/);
  assert.match(prompt.skillCatalog, /vortex-token-discipline/);
  assert.equal(prompt.skillCatalog.includes("For a bug fix, add the regression test first"), false);
  assert.ok(estimateTokens(prompt.coreRules) <= 160);
  assert.equal(prompt.coreRules.split("\n").length, 8);
  assert.ok(estimateTokens(prompt.skillCatalog) <= 500);
  await assert.rejects(readWorkspaceFile("skills/vortex-grounding/SKILL.md"), /protected/i);
});

test("malformed skills are skipped with a reason instead of breaking catalog discovery", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-skills-catalog-"));
  const warnings: string[] = [];
  try {
    await writeSkill(root, "usable");
    await writeSkill(root, "mismatch", "wrong-name");
    await writeSkill(root, "oversized", "oversized", "x".repeat(12 * 1_024 + 1));
    const outsideDirectory = path.join(root, "outside-skill");
    await mkdir(outsideDirectory, { recursive: true });
    await writeFile(path.join(outsideDirectory, "SKILL.md"), "---\nname: linked\ndescription: Outside fixture.\n---\n\nMust not be loaded.\n", "utf8");
    await symlink(outsideDirectory, path.join(root, "skills", "linked"));
    const catalog = await getSkillCatalog({ workspaceRoot: root, warn: (message) => warnings.push(message) });

    assert.deepEqual(catalog.map((skill) => skill.name), ["usable"]);
    assert.ok(warnings.some((warning) => warning.includes("mismatch") && /name/i.test(warning)));
    assert.ok(warnings.some((warning) => warning.includes("oversized") && /exceeds/i.test(warning)));
    assert.ok(warnings.some((warning) => warning.includes("linked") && /symlink/i.test(warning)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("useSkill rejects traversal and only loads explicitly selected in-skill references", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-skills-read-"));
  const active: LoadedSkill[] = [];
  try {
    const directory = await writeSkill(root, "grounded", "grounded", "Use the exact source before proposing. See [the checklist](references/checklist.md) and [the large reference](references/large.md).");
    await mkdir(path.join(directory, "references"), { recursive: true });
    await writeFile(path.join(directory, "references", "checklist.md"), "Read the source range first.\n", "utf8");
    await writeFile(path.join(directory, "references", "large.md"), "x".repeat(12 * 1_024 + 1), "utf8");

    const traversal = await useSkill({ name: "../outside" }, active, { workspaceRoot: root });
    assert.equal(traversal.ok, false);

    const loaded = await useSkill({ name: "grounded", references: ["references/checklist.md"] }, active, { workspaceRoot: root });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.data?.references[0]?.content, "Read the source range first.");
    const oversizedReference = await useSkill({ name: "grounded", references: ["references/large.md"] }, active, { workspaceRoot: root });
    assert.equal(oversizedReference.ok, false);
    assert.match(oversizedReference.error ?? "", /exceeds.*byte limit/i);

    const referenceTraversal = await useSkill({ name: "grounded", references: ["references/../SKILL.md"] }, [], { workspaceRoot: root });
    assert.equal(referenceTraversal.ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("at most two skill bodies can be active in one agent run", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-skills-limit-"));
  const active: LoadedSkill[] = [];
  try {
    await writeSkill(root, "one");
    await writeSkill(root, "two");
    await writeSkill(root, "three");

    assert.equal((await useSkill({ name: "one" }, active, { workspaceRoot: root })).ok, true);
    assert.equal((await useSkill({ name: "two" }, active, { workspaceRoot: root })).ok, true);
    const third = await useSkill({ name: "three" }, active, { workspaceRoot: root });

    assert.equal(active.length, 2);
    assert.equal(third.ok, false);
    assert.match(third.error ?? "", /two active/i);
    assert.equal(useSkillSchema.safeParse({ name: "one", references: ["a", "b", "c", "d"] }).success, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a skill reference cannot expose a protected file through a hard link", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "vortex-skills-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = await writeSkill(root, "grounded", "grounded", "See [the checklist](references/checklist.md).");
  const protectedFile = path.join(root, ".env");
  await writeFile(protectedFile, "private fixture\n");
  await mkdir(path.join(directory, "references"));
  await link(protectedFile, path.join(directory, "references", "checklist.md"));

  const loaded = await useSkill({ name: "grounded", references: ["references/checklist.md"] }, [], { workspaceRoot: root });
  assert.equal(loaded.ok, false);
  assert.match(loaded.error ?? "", /hard.link/i);
});

test("department routing automatically loads its mapped skills from the protected skills directory", async () => {
  const department = routeToDepartment("Implement a backend API endpoint");
  const loaded = await loadDepartmentSkills(department.id);

  assert.equal(department.id, "backend-engineering");
  assert.deepEqual(loaded.map((skill) => skill.name), ["vortex-stack-docs-first", "vortex-patch-workflow"]);
  assert.ok(loaded.every((skill) => skill.body.length > 0));
  assert.ok(loaded.reduce((sum, skill) => sum + skill.tokenEstimate, 0) <= 2_000);
});
