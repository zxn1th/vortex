export const DEFAULT_TOKEN_BUDGETS = {
  system: 1_200,
  toolSchemas: 500,
  skillCatalog: 500,
  activeSkillBodies: 2_000,
  repoMap: 1_500,
  memories: 800,
  summary: 800,
  recentTurns: 3_000,
  observation: 500,
} as const;

export type TokenSection = keyof typeof DEFAULT_TOKEN_BUDGETS;
export type TokenBudgetMap = Record<TokenSection, number>;

export const DEFAULT_PROMPT_TOKEN_BUDGET = Object.values(DEFAULT_TOKEN_BUDGETS)
  .reduce((total, value) => total + value, 0);
export const DEFAULT_COMPLETION_RESERVE_TOKENS = 2_048;

/** Replaceable token proxy. Provider-reported usage remains the source of actual counts. */
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

export function promptBudgetForContext(contextSize: number, completionReserve = DEFAULT_COMPLETION_RESERVE_TOKENS) {
  if (!Number.isSafeInteger(contextSize) || contextSize < 1 || !Number.isSafeInteger(completionReserve) || completionReserve < 0) {
    throw new RangeError("Context size and completion reserve must be safe integers with valid signs.");
  }
  return Math.min(DEFAULT_PROMPT_TOKEN_BUDGET, Math.max(0, contextSize - completionReserve));
}

/** Scale the plan's section targets proportionally when a smaller context is configured. */
export function allocateTokenBudgets(maxTokens = DEFAULT_PROMPT_TOKEN_BUDGET): TokenBudgetMap {
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 0) {
    throw new RangeError("Token budget must be a non-negative safe integer.");
  }

  const available = Math.min(maxTokens, DEFAULT_PROMPT_TOKEN_BUDGET);
  const sections = Object.entries(DEFAULT_TOKEN_BUDGETS) as Array<[TokenSection, number]>;
  const systemTarget = DEFAULT_TOKEN_BUDGETS.system;
  const systemTokens = Math.min(systemTarget, available);
  const otherSections = sections.filter(([section]) => section !== "system");
  const otherTargetTotal = DEFAULT_PROMPT_TOKEN_BUDGET - systemTarget;
  const otherAvailable = Math.min(otherTargetTotal, available - systemTokens);
  const exact = otherSections.map(([section, target]) => ({
    section,
    target,
    scaled: (target * otherAvailable) / otherTargetTotal,
  }));
  const allocated = Object.fromEntries([
    ["system", systemTokens],
    ...exact.map(({ section, scaled }) => [section, Math.floor(scaled)]),
  ]) as TokenBudgetMap;
  let remaining = otherAvailable - exact.reduce((total, item) => total + Math.floor(item.scaled), 0);

  for (const item of [...exact].sort((left, right) => (right.scaled % 1) - (left.scaled % 1))) {
    if (remaining === 0) break;
    if (allocated[item.section] < item.target) {
      allocated[item.section] += 1;
      remaining -= 1;
    }
  }

  return allocated;
}
