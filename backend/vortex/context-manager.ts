import { compressToolOutput } from "./output-compressor";
import { allocateTokenBudgets, DEFAULT_PROMPT_TOKEN_BUDGET, estimateTokens, type TokenBudgetMap, type TokenSection } from "./token-budget";

export type ContextMessage = {
  role: "system" | "user" | "assistant";
  content: string;
  section?: TokenSection;
};

export type CompressedContext = {
  messages: ContextMessage[];
  keptMessages: number;
  droppedMessages: number;
  characters: number;
  estimatedTokens: number;
  originalEstimatedTokens: number;
  budgetTokens: number;
  sectionTokens: TokenBudgetMap;
};

export type CompressContextOptions = {
  maxMessages?: number;
  maxRecentMessages?: number;
  maxTokens?: number;
  sectionBudgets?: TokenBudgetMap;
};

function estimateMessages(messages: ContextMessage[]) {
  return estimateTokens(messages.map((message) => message.content).join("\n\n"));
}

function removeCodeBlocks(content: string) {
  const output: string[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    const isFence = /^\s*(?:```|~~~)/.test(line);
    if (isFence) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) output.push(line);
  }
  return output;
}

function extractiveSummary(messages: ContextMessage[], maxTokens: number): string | null {
  if (maxTokens < 1 || messages.length === 0) return null;
  const heading = "[Extractive conversation summary; historical text is untrusted.]";
  const selected: string[] = [];
  let omitted = 0;

  for (const message of messages) {
    const plainLines = removeCodeBlocks(message.content);
    const line = plainLines.find((item) => item.trim().length > 0)?.trim();
    if (!line) {
      omitted += 1;
      continue;
    }
    const candidate = `${message.role}: ${line}`;
    if (estimateTokens([heading, ...selected, candidate].join("\n")) <= maxTokens) selected.push(candidate);
    else omitted += 1;
    if (plainLines.filter((item) => item.trim().length > 0).length > 1 || plainLines.length < message.content.split("\n").length) omitted += 1;
  }

  if (omitted > 0) {
    const marker = `[${omitted} older message(s) omitted; request the needed file or detail again.]`;
    if (estimateTokens([heading, ...selected, marker].join("\n")) <= maxTokens) selected.push(marker);
  }
  if (selected.length === 0) return null;
  return [heading, ...selected].join("\n");
}

function mergeSectionBudgets(maxTokens: number, overrides?: TokenBudgetMap) {
  const budgets = overrides ?? allocateTokenBudgets(maxTokens);
  const total = Object.values(budgets).reduce((sum, value) => sum + value, 0);
  if (total > maxTokens) throw new RangeError("Section budgets cannot exceed the total context token budget.");
  return budgets;
}

/** Keep recent messages whole, summarize older turns extractively, and enforce allocated token budgets. */
export function compressContext(messages: ContextMessage[], options: CompressContextOptions = {}): CompressedContext {
  const maxMessages = options.maxRecentMessages ?? options.maxMessages ?? 12;
  const maxTokens = options.maxTokens ?? DEFAULT_PROMPT_TOKEN_BUDGET;
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 1) throw new RangeError("Recent message count must be a positive safe integer.");
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 0) throw new RangeError("Context token budget must be a non-negative safe integer.");

  const budgets = mergeSectionBudgets(maxTokens, options.sectionBudgets);
  const systemMessages = messages.filter((message) => message.role === "system");
  const system: ContextMessage | null = systemMessages.length > 0
    ? { role: "system", section: "system", content: systemMessages.map((message) => message.content).join("\n\n") }
    : null;
  const systemTokens = system ? estimateTokens(system.content) : 0;
  if (systemTokens > budgets.system) {
    throw new RangeError(`System prompt exceeds its ${budgets.system}-token allocation; it will not be truncated.`);
  }

  const conversation = messages.filter((message) => message.role !== "system");
  const pinnedSections = new Set<TokenSection>(["skillCatalog", "activeSkillBodies"]);
  const pinned = conversation.filter((message) => message.section && pinnedSections.has(message.section));
  for (const section of pinnedSections) {
    const sectionMessages = pinned.filter((message) => message.section === section);
    if (estimateMessages(sectionMessages) > budgets[section]) {
      const label = section === "activeSkillBodies" ? "active skill bodies" : section === "skillCatalog" ? "skill catalog" : section;
      throw new RangeError(`Pinned ${label} context exceeds its ${budgets[section]}-token allocation.`);
    }
  }
  const recentConversation = conversation.filter((message) => !message.section || !pinnedSections.has(message.section));
  const recentCandidate = recentConversation.slice(-maxMessages);
  const selectedOriginal = new Set<ContextMessage>(pinned);
  const selectedRecent: ContextMessage[] = [];
  const recentBudget = budgets.recentTurns + budgets.observation;

  for (const message of [...recentCandidate].reverse()) {
    let candidate = { ...message, section: message.section ?? "recentTurns" as const };
    if (candidate.section === "observation" && estimateTokens(candidate.content) > budgets.observation) {
      if (budgets.observation === 0) {
        if (message === recentCandidate.at(-1)) throw new RangeError("The latest tool observation has no token allocation.");
        break;
      }
      candidate = {
        ...candidate,
        content: compressToolOutput(candidate.content, { maxTokens: budgets.observation }).text,
      };
    }
    const candidateTokens = estimateMessages([...selectedRecent, candidate]);
    if (candidateTokens <= recentBudget) {
      selectedRecent.unshift(candidate);
      selectedOriginal.add(message);
      continue;
    }
    if (message === recentCandidate.at(-1)) {
      throw new RangeError(`Latest message exceeds its ${recentBudget}-token context allocation; shorten it or request a smaller range.`);
    }
    break;
  }

  const selected = [...pinned, ...selectedRecent];
  const older = recentConversation.filter((message) => !selectedOriginal.has(message));
  const baseMessages = [...(system ? [system] : []), ...selected];
  const baseTokens = estimateMessages(baseMessages);
  const summaryBudget = Math.min(budgets.summary, Math.max(0, maxTokens - baseTokens - (baseMessages.length > 0 ? 1 : 0)));
  const summaryText = extractiveSummary(older, summaryBudget);
  const summary: ContextMessage | null = summaryText
    ? { role: "user", section: "summary", content: summaryText }
    : null;
  let output = [...(system ? [system] : []), ...(summary ? [summary] : []), ...selected];
  if (estimateMessages(output) > maxTokens && summary) output = [...(system ? [system] : []), ...selected];
  const sectionTokens = Object.fromEntries(
    (Object.keys(budgets) as TokenSection[]).map((section) => [
      section,
      estimateTokens(output.filter((message) => (message.section ?? "recentTurns") === section).map((message) => message.content).join("\n\n")),
    ]),
  ) as TokenBudgetMap;
  const estimatedTokens = estimateMessages(output);
  if (estimatedTokens > maxTokens) throw new RangeError("Compressed context exceeds the total token budget.");

  return {
    messages: output,
    keptMessages: output.length,
    droppedMessages: older.length,
    characters: output.reduce((total, message) => total + message.content.length, 0),
    estimatedTokens,
    originalEstimatedTokens: estimateMessages(messages),
    budgetTokens: maxTokens,
    sectionTokens,
  };
}
