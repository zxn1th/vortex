import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateTokenBudgets, estimateTokens } from "../vortex/token-budget";
import { compressContext } from "../vortex/context-manager";

test("compressContext merges all system messages into one preserved contract", () => {
  const result = compressContext([
    { role: "system", content: "Engineering constitution." },
    { role: "system", content: "ReAct tools and JSON contract." },
    { role: "user", content: "Change the health route." },
  ]);

  const systems = result.messages.filter((message) => message.role === "system");
  assert.equal(systems.length, 1);
  assert.match(systems[0]?.content ?? "", /Engineering constitution\./);
  assert.match(systems[0]?.content ?? "", /ReAct tools and JSON contract\./);
  assert.equal(result.messages.filter((message) => message.role === "user").length, 1);
});

test("compressContext summarizes older turns and preserves recent messages whole within budget", () => {
  const messages = [
    { role: "system" as const, content: "Stable system contract." },
    { role: "user" as const, content: `Earlier objective: repair the health route.\n${"Verbose old detail.\n".repeat(30)}` },
    { role: "assistant" as const, content: `Earlier result: the route is thin.\n${"Verbose old result.\n".repeat(30)}` },
    { role: "user" as const, content: "Latest objective: inspect the audit handler." },
  ];
  const compressed = compressContext(messages, {
    maxTokens: 80,
    maxRecentMessages: 2,
    sectionBudgets: { system: 10, toolSchemas: 0, skillCatalog: 0, activeSkillBodies: 0, repoMap: 0, memories: 0, summary: 30, recentTurns: 40, observation: 0 },
  });

  assert.ok(compressed.estimatedTokens <= 80);
  assert.equal(compressed.messages.at(-1)?.content, "Latest objective: inspect the audit handler.");
  assert.ok(compressed.messages.some((message) => message.content.includes("Extractive conversation summary")));
  assert.ok(compressed.messages.some((message) => message.content.includes("Earlier objective: repair the health route.")));
  assert.equal(compressed.messages.some((message) => message.content.includes("Earlier result: the route is thin.")), false);
  assert.ok(compressed.originalEstimatedTokens > compressed.estimatedTokens);
  assert.equal(estimateTokens(compressed.messages.map((message) => message.content).join("\n\n")), compressed.estimatedTokens);
});

test("compressContext refuses an oversized recent message instead of tail-slicing it", () => {
  const latest = `Objective:\n\n\`\`\`ts\n${"const value = 1;\n".repeat(80)}\`\`\`\nReview this file.`;
  assert.throws(() => compressContext([
    { role: "system", content: "Contract." },
    { role: "user", content: latest },
  ], {
    maxTokens: 40,
    maxRecentMessages: 2,
    sectionBudgets: { system: 10, toolSchemas: 0, skillCatalog: 0, activeSkillBodies: 0, repoMap: 0, memories: 0, summary: 0, recentTurns: 30, observation: 0 },
  }), /Latest message exceeds/);
});

test("compressContext keeps a contiguous recent suffix when an intervening message exceeds budget", () => {
  const compressed = compressContext([
    { role: "system", content: "Contract." },
    { role: "user", content: "Earlier request: keep the health route context." },
    { role: "assistant", content: `Large intermediate result: ${"detail ".repeat(100)}` },
    { role: "user", content: "Latest request: inspect the audit handler." },
  ], {
    maxTokens: 110,
    maxRecentMessages: 3,
    sectionBudgets: { system: 10, toolSchemas: 0, skillCatalog: 0, activeSkillBodies: 0, repoMap: 0, memories: 0, summary: 40, recentTurns: 60, observation: 0 },
  });

  assert.equal(compressed.messages.at(-1)?.content, "Latest request: inspect the audit handler.");
  assert.equal(compressed.messages.some((message) => message.content.includes("Earlier request")), true);
  assert.equal(compressed.messages.some((message) => message.content.includes("Large intermediate result")), false);
  assert.ok(compressed.estimatedTokens <= 110);
});

test("compressContext pins active skill bodies whole outside the rolling recent-message window", () => {
  const skillBody = "Skill guidance line one.\nSkill guidance line two.\nSkill guidance line three.";
  const messages = [
    { role: "user" as const, section: "activeSkillBodies" as const, content: skillBody },
    ...Array.from({ length: 16 }, (_, index) => ({
      role: index % 2 === 0 ? "assistant" as const : "user" as const,
      section: "recentTurns" as const,
      content: `Turn ${index} has ordinary discussion.`,
    })),
  ];

  const context = compressContext(messages);
  const pinned = context.messages.find((message) => message.section === "activeSkillBodies");

  assert.equal(pinned?.content, skillBody);
  assert.ok(context.sectionTokens.activeSkillBodies >= 1);
});

test("compressContext refuses active skill bodies above their section allocation", () => {
  const budgets = allocateTokenBudgets();
  budgets.activeSkillBodies = 2;

  assert.throws(() => compressContext([
    { role: "user", section: "activeSkillBodies", content: "This body needs more than two tokens." },
  ], { sectionBudgets: budgets }), /active skill.*allocation/i);
});
