import assert from "node:assert/strict";
import { test } from "node:test";
import { canApplyPatches } from "../vortex/autonomy-gate";
import { aegisInboundSchema } from "../vortex/contracts";
import { checklistForRun, qualityScoresForEvidence, releaseReadiness } from "../vortex/quality-engine";
import { assessForClarification, resolveOperationalMode } from "../vortex/requirements-engine";
import type { EngineeringRunRecord } from "../vortex/types";

function run(overrides: Partial<EngineeringRunRecord> = {}): EngineeringRunRecord {
  return {
    id: "00000000-0000-4000-8000-000000000000",
    objective: "Add a health banner",
    mode: "EXISTING",
    autonomyLevel: "ASSISTED",
    status: "patches_staged",
    currentStage: "EXECUTE",
    progress: 45,
    currentDepartment: "frontend-engineering",
    input: {},
    technicalPlan: [],
    acceptanceCriteria: [],
    modifiedFiles: [],
    testEvidence: [],
    qualityScores: {},
    risks: [],
    clarificationRequest: null,
    approvalRequired: false,
    stagedPatches: [{ filePath: "src/x.ts", operation: "create", replaceBlock: "x", rationale: "test patch" }],
    snapshotId: null,
    humanApprovedAt: null,
    blockers: [],
    deliveredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

test("autonomy gate: ASSISTED and CRITICAL need human approval, AUTONOMOUS does not", () => {
  assert.equal(canApplyPatches(run(), false).allowed, false);
  assert.equal(canApplyPatches(run({ autonomyLevel: "CRITICAL" }), false).allowed, false);
  assert.equal(canApplyPatches(run({ humanApprovedAt: new Date() }), false).allowed, false);
  assert.equal(canApplyPatches(run(), true).allowed, true);
  assert.equal(canApplyPatches(run({ autonomyLevel: "AUTONOMOUS" }), false).allowed, true);
});

test("autonomy gate: open clarification, empty stage, or already-applied batch blocks execution", () => {
  const blocked = canApplyPatches(run({ autonomyLevel: "AUTONOMOUS", clarificationRequest: { question: "?", reason: "r", requiresExplicitApproval: true } }), false);
  assert.equal(blocked.allowed, false);
  assert.equal(canApplyPatches(run({ autonomyLevel: "AUTONOMOUS", stagedPatches: [] }), false).allowed, false);
  assert.equal(canApplyPatches(run({ autonomyLevel: "AUTONOMOUS", status: "patches_applied", snapshotId: "abc" }), false).allowed, false);
});

test("requirements engine routes modes and halts on destructive or conflicting intent", () => {
  const base = aegisInboundSchema.parse({ objective: "Deploy the docker stack to staging" });
  assert.equal(resolveOperationalMode(base), "INFRA");
  assert.equal(resolveOperationalMode(aegisInboundSchema.parse({ objective: "Fix the failing login bug" })), "DEBUG");
  const destructive = assessForClarification(aegisInboundSchema.parse({ objective: "Drop table users in production" }));
  assert.equal(destructive?.requiresExplicitApproval, true);
  const conflicting = assessForClarification(aegisInboundSchema.parse({ objective: "Implement caching", constraints: ["read-only investigation"] }));
  assert.equal(conflicting?.requiresExplicitApproval, true);
  assert.equal(assessForClarification(aegisInboundSchema.parse({ objective: "Add an index on audit_events.run_id" })), null);
});

test("quality engine scores gates from the latest evidence and gates delivery on the checklist", () => {
  const evidence = [
    { kind: "typecheck", exitCode: 1 },
    { kind: "typecheck", exitCode: 0 },
    { kind: "lint", exitCode: 0 },
    { kind: "unit-tests", exitCode: 0 },
    { kind: "security-scan", exitCode: 0 },
    { kind: "api-db-integration", exitCode: 0 },
    { kind: "deployment-health", exitCode: 0, latencyMs: 120 },
    { kind: "diff-review", exitCode: 0 },
    { kind: "documentation", exitCode: 0 },
    { kind: "requirements-review", exitCode: 0 },
  ];
  const scores = qualityScoresForEvidence(evidence);
  assert.equal(scores.correctness, 100);
  assert.equal(scores.security, 100);
  assert.equal(scores.performance, 100);

  const pending = releaseReadiness(checklistForRun(run({ testEvidence: evidence })));
  assert.equal(pending.deliverable, false, "production build and user journeys lack evidence");
  const documented = releaseReadiness(
    checklistForRun(run({ testEvidence: evidence, blockers: [{ item: 5, reason: "build runs in CI" }, { item: 7, reason: "no browser suite yet" }] })),
  );
  assert.equal(documented.deliverable, true);
  assert.equal(documented.passed, 8);
  assert.equal(documented.blocked, 2);
});
