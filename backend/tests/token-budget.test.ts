import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateTokenBudgets, DEFAULT_TOKEN_BUDGETS, estimateTokens, promptBudgetForContext } from "../vortex/token-budget";

test("estimateTokens is a replaceable conservative characters-per-four proxy", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("1234"), 1);
  assert.equal(estimateTokens("12345"), 2);
});

test("section allocations honor plan targets and never exceed the available budget", () => {
  const standard = allocateTokenBudgets();
  assert.deepEqual(standard, DEFAULT_TOKEN_BUDGETS);
  assert.equal(Object.values(standard).reduce((sum, value) => sum + value, 0), 10_800);

  const constrained = allocateTokenBudgets(5_400);
  assert.ok(Object.values(constrained).reduce((sum, value) => sum + value, 0) <= 5_400);
  for (const [section, target] of Object.entries(constrained)) {
    assert.ok(target <= DEFAULT_TOKEN_BUDGETS[section as keyof typeof DEFAULT_TOKEN_BUDGETS]);
  }
  const small = allocateTokenBudgets(2_048);
  assert.equal(small.system, 1_200, "the safety contract keeps its full allocation when context is constrained");
  assert.equal(Object.values(small).reduce((sum, value) => sum + value, 0), 2_048);
});

test("invalid section budgets are rejected", () => {
  assert.throws(() => allocateTokenBudgets(-1), /non-negative safe integer/);
});

test("prompt budget reserves room for completion and is capped by the plan targets", () => {
  assert.equal(promptBudgetForContext(16_384), 10_800);
  assert.equal(promptBudgetForContext(4_096), 2_048);
  assert.equal(promptBudgetForContext(1_024), 0);
  assert.throws(() => promptBudgetForContext(0), /safe integers/);
});
