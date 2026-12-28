import { redactSensitiveText } from "./security";
import { estimateTokens } from "./token-budget";

export type OutputCompressionOptions = {
  command?: string;
  exitCode?: number;
  maxTokens?: number;
};

export type OutputCompression = {
  text: string;
  originalTokens: number;
  estimatedTokens: number;
  omittedLines: number;
};

type TextUnit = { text: string; lineCount: number };

const DEFAULT_OUTPUT_TOKEN_BUDGET = 500;
const ELISION_MARKER = (count: number) => `[${count} lines elided - request a range with readFile]`;
const ANSI_ESCAPE = /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g;
const VERIFICATION_COMMAND = /(?:^|\b)(?:tsc|typecheck|eslint|lint|node\s+--test|npm\s+run\s+check|npm\s+(?:run\s+)?test|(?:vitest|jest))(?:\b|$)/i;
const FAILURE_LINE = /(?:\berror\b|\bfailed\b|\bfailure\b|\bnot ok\b|\bfatal\b|\buncaught\b|✖|\bTS\d{4}\b|\bERR_[A-Z_]+\b)/i;
const NODE_TEST_SUMMARY = /^\s*ℹ\s+(?:tests|pass|fail)\s+\d+\b/i;
const SUMMARY_LINE = /(?:\b\d+\s+(?:pass(?:ed)?|fail(?:ed)?|errors?|warnings?|problems?)\b|\b(?:pass(?:ed)?|fail(?:ed)?|problems?)\b.*\b\d+\b|\bcompiled successfully\b|\bcompleted successfully\b|\bno diagnostics\b)/i;

function elisionMarker(count: number, maxTokens: number) {
  const full = ELISION_MARKER(count);
  if (estimateTokens(full) <= maxTokens) return full;
  const compact = `[${count} lines elided]`;
  return estimateTokens(compact) <= maxTokens ? compact : "…";
}

function stripAnsi(text: string) {
  return text.replace(ANSI_ESCAPE, "");
}

function collapseRepeatedLines(text: string) {
  const lines = text.split("\n");
  const output: string[] = [];
  let inFence = false;

  for (let index = 0; index < lines.length;) {
    const line = lines[index] ?? "";
    if (/^\s*(?:```|~~~)/.test(line)) inFence = !inFence;
    if (inFence || line.trim() === "") {
      output.push(line);
      index += 1;
      continue;
    }

    let end = index + 1;
    while (end < lines.length && lines[end] === line) end += 1;
    const count = end - index;
    output.push(count > 1 ? `${line} [repeated ${count} times]` : line);
    index = end;
  }

  return output.join("\n");
}

function verificationOutput(text: string, command: string, exitCode?: number) {
  const lines = text.split("\n");
  const selected = lines.filter((line) => FAILURE_LINE.test(line) || NODE_TEST_SUMMARY.test(line) || SUMMARY_LINE.test(line));
  if (selected.length > 0) return [...new Set(selected)].join("\n");
  if (exitCode === 0) return `[${command} completed successfully; no diagnostics.]`;
  return text;
}

function groupCodeBlocks(text: string): TextUnit[] {
  const lines = text.split("\n");
  const units: TextUnit[] = [];
  let pending: string[] = [];
  let fence: string | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence === null && fenceMatch) {
      if (pending.length > 0) units.push({ text: pending.join("\n"), lineCount: pending.length });
      pending = [line];
      fence = fenceMatch[1]?.[0] ?? "`";
      continue;
    }
    if (fence !== null) {
      pending.push(line);
      if (fenceMatch?.[1]?.[0] === fence) {
        units.push({ text: pending.join("\n"), lineCount: pending.length });
        pending = [];
        fence = null;
      }
      continue;
    }
    units.push({ text: line, lineCount: 1 });
  }

  if (pending.length > 0) units.push({ text: pending.join("\n"), lineCount: pending.length });
  return units;
}

function headAndTail(text: string, maxTokens: number) {
  const units = groupCodeBlocks(text);
  if (units.length === 0) return { text: "", omittedLines: 0 };
  const selected = new Map<number, string>();
  let left = 0;
  let right = units.length - 1;
  let takeLeft = true;
  let leftClosed = false;
  let rightClosed = false;

  const render = () => {
    const kept = [...selected.keys()].sort((a, b) => a - b);
    const output: string[] = [];
    let omitted = 0;
    let cursor = 0;
    for (const index of kept) {
      if (index > cursor) {
        const count = units.slice(cursor, index).reduce((total, unit) => total + unit.lineCount, 0);
        output.push(elisionMarker(count, maxTokens));
        omitted += count;
      }
      output.push(selected.get(index) ?? "");
      cursor = index + 1;
    }
    if (cursor < units.length) {
      const count = units.slice(cursor).reduce((total, unit) => total + unit.lineCount, 0);
      output.push(elisionMarker(count, maxTokens));
      omitted += count;
    }
    return { text: output.join("\n"), omittedLines: omitted };
  };

  while (left <= right && (!leftClosed || !rightClosed)) {
    const useLeft = takeLeft ? !leftClosed : rightClosed;
    const index = useLeft ? left : right;
    const candidate = units[index];
    if (!candidate) break;
    const previous = selected.get(index);
    selected.set(index, candidate.text);
    const rendered = render();
    if (estimateTokens(rendered.text) <= maxTokens) {
      if (useLeft) left += 1;
      else right -= 1;
    } else {
      if (previous === undefined) selected.delete(index);
      if (useLeft) leftClosed = true;
      else rightClosed = true;
    }
    takeLeft = !takeLeft;
  }

  const rendered = render();
  return estimateTokens(rendered.text) <= maxTokens
    ? rendered
    : { text: "…", omittedLines: units.reduce((total, unit) => total + unit.lineCount, 0) };
}

export function compressToolOutput(text: string, options: OutputCompressionOptions = {}): OutputCompression {
  const maxTokens = options.maxTokens ?? DEFAULT_OUTPUT_TOKEN_BUDGET;
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw new RangeError("Output token budget must be a positive safe integer.");
  }

  const originalTokens = estimateTokens(text);
  let cleaned = collapseRepeatedLines(redactSensitiveText(stripAnsi(text)));
  const command = options.command?.trim() ?? "";
  if (command && VERIFICATION_COMMAND.test(command)) cleaned = verificationOutput(cleaned, command, options.exitCode);

  if (estimateTokens(cleaned) <= maxTokens) {
    return { text: cleaned, originalTokens, estimatedTokens: estimateTokens(cleaned), omittedLines: 0 };
  }

  const compressed = headAndTail(cleaned, maxTokens);
  return {
    ...compressed,
    originalTokens,
    estimatedTokens: estimateTokens(compressed.text),
  };
}
