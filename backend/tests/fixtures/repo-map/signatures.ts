import { normalizeMode } from "./mode";

export interface RunOptions {
  mode: "preview" | "apply";
}

export type RunId = string;

export function createRun(options: RunOptions): RunId {
  return normalizeMode(options.mode);
}

export const createDraft = (name: string): RunOptions => ({
  mode: name as RunOptions["mode"],
});

export { createRun as launchRun };
