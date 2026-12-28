import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import type { ReactAgentDependencies } from "../vortex/react-agent";
import { WORKSPACE_ROOT } from "../workspace-root";

const ignoreSkillActivation = async () => {};

test("ReAct converts a write request into a reviewed diff without changing the workspace", async () => {
  const temporaryDirectory = await mkdtemp(path.join(WORKSPACE_ROOT, "backend/tests/react-agent-"));
  const filePath = path.join(temporaryDirectory, "sample.ts");
  const relativePath = path.relative(WORKSPACE_ROOT, filePath).split(path.sep).join("/");
  const original = "export const value = 'before';\n";
  const originalDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  const modelResponses = [
    { thought: "write a file", action: "tool", toolName: "writeFile", toolArgs: { filePath: relativePath, content: "export const value = 'after';\n" } },
    { thought: "propose a patch", action: "tool", toolName: "proposePatch", toolArgs: { filePath: relativePath, operation: "modify" } },
    { thought: "propose a reviewed patch", action: "tool", toolName: "proposePatch", toolArgs: { filePath: relativePath, operation: "modify", searchBlock: "before", replaceBlock: "after", rationale: "Update the example value for the request." } },
    { thought: "finish", action: "final", finalAnswer: "The proposed patch is ready for review." },
    { thought: "finish the follow-up", action: "final", finalAnswer: "The proposal remains available." },
  ];
  const chatHistories: Array<Array<{ role: string; content: string }>> = [];

  await writeFile(filePath, original, "utf8");

  try {
    const { runReActAgent } = await import("../vortex/react-agent");
    const dependencies: ReactAgentDependencies = {
      recordSkillActivation: ignoreSkillActivation,
      generateModelResponse: async (messages, options) => {
        chatHistories.push(messages);
        assert.match(options?.systemPrompt ?? "", /proposePatch/);
        const modelResponse = modelResponses.shift();
        assert.ok(modelResponse, "the agent should request no more than the prepared model turns");
        return {
          ok: true,
          provider: "test",
          model: "test-model",
          text: JSON.stringify(modelResponse),
          promptTokens: 32,
          tokensGenerated: 8,
          durationNs: 1_000_000_000,
        };
      },
    };
    const events = [];
    for await (const event of runReActAgent("test-session", "Update the sample value", null, dependencies)) events.push(event);

    assert.equal(await readFile(filePath, "utf8"), original);
    const artifact = events.find((event) => event.kind === "code-artifact");
    assert.ok(artifact, "a valid proposal should emit a code artifact");
    assert.match(artifact.artifactContent ?? "", /\+.*after/);
    assert.ok(chatHistories[1]?.some((message) => message.role === "user" && /repair|validation/i.test(message.content)));
    assert.ok(chatHistories[2]?.some((message) => message.role === "user" && /replaceBlock|rationale/i.test(message.content)));
    const completed = events.find((event) => event.kind === "done");
    assert.deepEqual(completed?.proposedPatches?.map((patch) => patch.filePath), [relativePath]);
    const followUpEvents = [];
    for await (const event of runReActAgent("test-session", "Keep the proposal ready for review", null, dependencies)) followUpEvents.push(event);
    const followUpDone = followUpEvents.find((event) => event.kind === "done");
    assert.deepEqual(followUpDone?.proposedPatches?.map((patch) => patch.filePath), [relativePath]);
  } finally {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("ReAct patch arguments reject deletions and unrecognized fields", async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  try {
    const { proposePatchSchema } = await import("../vortex/dev-tools");
    const base = {
      filePath: "src/example.ts",
      replaceBlock: "export const value = 1;",
      rationale: "Keep the example source unchanged.",
    };
    assert.equal(proposePatchSchema.safeParse({ ...base, operation: "delete" }).success, false);
    assert.equal(proposePatchSchema.safeParse({ ...base, operation: "create", unexpected: true }).success, false);
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
  }
});

test("ReAct reads large files as outlines and uses session references for unchanged re-reads", async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  const temporaryDirectory = await mkdtemp(path.join(WORKSPACE_ROOT, "backend/tests/react-read-cache-"));
  const filePath = path.join(temporaryDirectory, "large.ts");
  const lines = Array.from({ length: 180 }, (_, index) => `const row${index} = ${index};`);
  lines[60] = "export function target() {";
  lines[61] = "  return 'selected';";
  lines[62] = "}";
  await writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
  const responses = [
    { action: "tool", thought: "inspect the file", toolName: "readFile", toolArgs: { filePath: "large.ts" } },
    { action: "tool", thought: "confirm the read", toolName: "readFile", toolArgs: { filePath: "large.ts" } },
    { action: "final", thought: "finish", finalAnswer: "The outline and cached reference are ready." },
  ];
  const histories: Array<Array<{ role: string; content: string; section?: string }>> = [];

  try {
    const { runReActAgent } = await import("../vortex/react-agent");
    const events = [];
    for await (const event of runReActAgent("large-read-session", "Inspect the exported API", null, {
      workspaceRoot: temporaryDirectory,
      recordSkillActivation: ignoreSkillActivation,
      generateModelResponse: async (messages, options) => {
        histories.push(messages.map((message) => ({ ...message })));
        assert.match(options?.systemPrompt ?? "", /startLine.*endLine/);
        const response = responses.shift();
        assert.ok(response);
        return {
          ok: true,
          provider: "test",
          model: "test-model",
          text: JSON.stringify(response),
          promptTokens: 30,
          tokensGenerated: 6,
          durationNs: 1,
        };
      },
    })) events.push(event);

    const outlineObservation = histories[1]?.at(-1);
    assert.equal(outlineObservation?.section, "recentTurns");
    assert.match(outlineObservation?.content ?? "", /export function target/);
    assert.match(outlineObservation?.content ?? "", /elided/);
    assert.equal(outlineObservation?.content.includes("const row100 = 100;"), false);

    const unchangedObservation = histories[2]?.at(-1)?.content ?? "";
    assert.match(unchangedObservation, /unchanged/);
    assert.match(unchangedObservation, /read-[a-f0-9]{20}/);
    assert.equal(unchangedObservation.includes("export function target"), false);
    assert.equal(events.at(-1)?.kind, "done");
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("ReAct exposes a budgeted repo map and reads an exact symbol body", async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  const responses = [
    { action: "tool", thought: "map the repository", toolName: "repoMap", toolArgs: { objective: "createRun", budget: 220, limit: 8 } },
    { action: "tool", thought: "read the function", toolName: "readSymbol", toolArgs: { filePath: "backend/tests/fixtures/repo-map/signatures.ts", name: "createRun" } },
    { action: "final", thought: "finish", finalAnswer: "The selected symbol body is available." },
  ];
  const histories: Array<Array<{ role: string; content: string; section?: string }>> = [];
  const events = [];

  try {
    const { runReActAgent } = await import("../vortex/react-agent");
    for await (const event of runReActAgent("symbol-tools-session", "Inspect createRun", null, {
      workspaceRoot: WORKSPACE_ROOT,
      recordSkillActivation: ignoreSkillActivation,
      generateModelResponse: async (messages, options) => {
        histories.push(messages.map((message) => ({ ...message })));
        assert.match(options?.systemPrompt ?? "", /repoMap: \{"objective":.*"budget":/);
        assert.match(options?.systemPrompt ?? "", /readSymbol: \{"filePath":.*"name":/);
        const response = responses.shift();
        assert.ok(response);
        return {
          ok: true,
          provider: "test",
          model: "test-model",
          text: JSON.stringify(response),
          promptTokens: 32,
          tokensGenerated: 8,
          durationNs: 1,
        };
      },
    })) events.push(event);

    assert.equal(histories[1]?.at(-1)?.section, "repoMap");
    assert.match(histories[2]?.at(-1)?.content ?? "", /function createRun\(options: RunOptions\)/);
    assert.equal(histories[2]?.at(-1)?.content.includes("createDraft"), false);
    assert.equal(events.at(-1)?.kind, "done");
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
  }
});

test("ReAct adds skill metadata to the contract and department skills as a separate context section", async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  const histories: Array<Array<{ role: string; content: string; section?: string }>> = [];
  const activations: Array<{ name: string; reason: string; departmentId?: string; runId: string | null }> = [];
  try {
    const { runReActAgent } = await import("../vortex/react-agent");
    for await (const _event of runReActAgent("backend-skill-session", "Implement a backend API endpoint", null, {
      workspaceRoot: WORKSPACE_ROOT,
      recordSkillActivation: async (record) => { activations.push(record); },
      generateModelResponse: async (messages, options) => {
        histories.push(messages.map((message) => ({ ...message })));
        assert.match(options?.systemPrompt ?? "", /Always-on grounding and token rules:/);
        assert.ok(messages.some((message) => message.section === "skillCatalog" && /Skill catalog \(metadata only/.test(message.content)));
        assert.ok(messages.some((message) => message.section === "skillCatalog" && /vortex-stack-docs-first/.test(message.content)));
        assert.equal((options?.systemPrompt ?? "").includes("vortex-stack-docs-first"), false);
        assert.equal((options?.systemPrompt ?? "").includes("Before editing `frontend/`, read the relevant guide"), false);
        return {
          ok: true,
          provider: "test",
          model: "test-model",
          text: JSON.stringify({ action: "final", thought: "finish", finalAnswer: "The mapped skills are active." }),
          promptTokens: 32,
          tokensGenerated: 8,
          durationNs: 1,
        };
      },
    })) { /* consume the stream */ }

    const activeSkills = histories[0]?.filter((message) => message.section === "activeSkillBodies") ?? [];
    assert.equal(activeSkills.length, 2);
    assert.ok(activeSkills.some((message) => message.content.includes("Before editing `frontend/`, read the relevant guide")));
    assert.ok(activeSkills.some((message) => message.content.includes("For a bug fix, add the regression test first")));
    assert.deepEqual(activations.map(({ name, reason, departmentId, runId }) => ({ name, reason, departmentId, runId })), [
      { name: "vortex-stack-docs-first", reason: "department-routing", departmentId: "backend-engineering", runId: null },
      { name: "vortex-patch-workflow", reason: "department-routing", departmentId: "backend-engineering", runId: null },
    ]);
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
  }
});

test("ReAct useSkill loads a requested body into pinned context without returning the body in tool events", async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgres://vortex-test:vortex-test@127.0.0.1:5432/vortex_test";
  const workspaceRoot = await mkdtemp(path.join(WORKSPACE_ROOT, "backend/tests/react-use-skill-"));
  const skillDirectory = path.join(workspaceRoot, "skills", "review-helper");
  const body = "SPECIAL_SKILL_BODY_42: inspect the source before proposing.";
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(path.join(skillDirectory, "SKILL.md"), `---\nname: review-helper\ndescription: A review fixture.\n---\n\n${body}\n`, "utf8");
  const histories: Array<Array<{ role: string; content: string; section?: string }>> = [];
  const activations: Array<{ name: string; reason: string; departmentId?: string; runId: string | null }> = [];
  const responses = [
    { action: "tool", thought: "load a skill", toolName: "useSkill", toolArgs: { name: "review-helper" } },
    { action: "final", thought: "finish", finalAnswer: "The selected guidance is active." },
  ];

  try {
    const { runReActAgent } = await import("../vortex/react-agent");
    const events = [];
    for await (const event of runReActAgent("explicit-skill-session", "Review this task", null, {
      workspaceRoot,
      recordSkillActivation: async (record) => { activations.push(record); },
      generateModelResponse: async (messages) => {
        histories.push(messages.map((message) => ({ ...message })));
        const response = responses.shift();
        assert.ok(response);
        return {
          ok: true,
          provider: "test",
          model: "test-model",
          text: JSON.stringify(response),
          promptTokens: 32,
          tokensGenerated: 8,
          durationNs: 1,
        };
      },
    })) events.push(event);

    assert.equal(histories[0]?.some((message) => message.content.includes(body)), false);
    assert.ok(histories[1]?.some((message) => message.section === "activeSkillBodies" && message.content.includes(body)));
    const result = events.find((event) => event.kind === "tool-call-result" && event.toolName === "useSkill");
    assert.equal(JSON.stringify(result?.toolResult).includes(body), false);
    assert.deepEqual(activations, [{ name: "review-helper", reason: "useSkill", runId: null }]);
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
