import type { EngineeringRunRecord } from "./types";

export const QUALITY_GATES = [
  { key: "functionality", label: "Functionality" },
  { key: "correctness", label: "Correctness" },
  { key: "reliability", label: "Reliability" },
  { key: "security", label: "Security" },
  { key: "performance", label: "Performance" },
  { key: "maintainability", label: "Maintainability" },
] as const;

export const RELEASE_CHECKLIST = [
  "Requirements satisfied",
  "No unintended file destruction",
  "No known critical security issues",
  "Relevant automated tests pass",
  "Production build succeeds",
  "API and database integrations verified",
  "Important user journeys tested",
  "Documentation updated",
  "Final changes reviewed (diff audit)",
  "Deployment health verified (if applicable)",
] as const;

/** Maps checklist position → evidence kind that proves it. */
export const CHECKLIST_EVIDENCE: Record<number, string> = {
  1: "requirements-review",
  2: "diff-review",
  3: "security-scan",
  4: "unit-tests",
  5: "production-build",
  6: "api-db-integration",
  7: "user-journeys",
  8: "documentation",
  9: "diff-review",
  10: "deployment-health",
};

export type ChecklistItem = {
  id: number;
  label: string;
  status: "passed" | "failed" | "pending" | "blocked";
  blocker?: string;
};

export type Evidence = Record<string, unknown>;
export const evidenceStartKey = "_vortexEvidenceStart";

export function currentRunEvidence(run: EngineeringRunRecord) {
  const start = run.input[evidenceStartKey];
  return typeof start === "number" && Number.isSafeInteger(start) && start >= 0
    ? run.testEvidence.slice(start) : run.testEvidence;
}

/** Latest evidence of a kind wins, so re-verification after a fix supersedes an earlier failure. */
export function latestEvidence(evidence: Evidence[], kind: string) {
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const item = evidence[index];
    if (item.kind === kind && typeof item.exitCode === "number") return item;
  }
  return undefined;
}

function score(evidence: Evidence[], kinds: string[]): number | null {
  const found = kinds.map((kind) => latestEvidence(evidence, kind)).filter(Boolean) as Evidence[];
  if (found.length === 0) return null;
  const passed = found.filter((item) => item.exitCode === 0).length;
  return Math.round((passed / found.length) * 100);
}

export function qualityScoresForEvidence(evidence: Evidence[] = []): Record<string, number | null> {
  const health = latestEvidence(evidence, "deployment-health");
  const latency = typeof health?.latencyMs === "number" ? health.latencyMs : null;
  return {
    functionality: score(evidence, ["unit-tests"]),
    correctness: score(evidence, ["typecheck", "lint"]),
    reliability: score(evidence, ["unit-tests", "api-db-integration", "deployment-health"]),
    security: score(evidence, ["security-scan"]),
    performance: latency === null ? null : latency <= 1_500 ? 100 : latency <= 5_000 ? 60 : 20,
    maintainability: score(evidence, ["lint", "production-build"]),
  };
}

export function checklistForRun(run: EngineeringRunRecord | null): ChecklistItem[] {
  const evidence = run ? currentRunEvidence(run) : [];
  const blockers = new Map((run?.blockers ?? []).map((blocker) => [blocker.item, blocker.reason]));
  return RELEASE_CHECKLIST.map((label, index) => {
    const id = index + 1;
    const item = latestEvidence(evidence, CHECKLIST_EVIDENCE[id]);
    let status: ChecklistItem["status"] = "pending";
    if (item) status = item.exitCode === 0 ? "passed" : "failed";
    if (status !== "passed" && blockers.has(id)) {
      return { id, label, status: "blocked", blocker: blockers.get(id) };
    }
    return { id, label, status };
  });
}

export function releaseReadiness(checklist: ChecklistItem[]) {
  const passed = checklist.filter((item) => item.status === "passed").length;
  const failed = checklist.filter((item) => item.status === "failed").length;
  const blocked = checklist.filter((item) => item.status === "blocked").length;
  return {
    passed,
    failed,
    blocked,
    pending: checklist.length - passed - failed - blocked,
    percentage: Math.round((passed / checklist.length) * 100),
    deliverable: checklist.every((item) => item.status === "passed" || item.status === "blocked"),
  };
}
