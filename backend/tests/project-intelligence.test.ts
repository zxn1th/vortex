import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectProject, rankProjectPaths } from "../vortex/project-intelligence";

test("inspectProject initializes Tree-sitter before constructing the parser", async () => {
  const project = await inspectProject({ refresh: true });

  assert.equal(project.parserAvailable, true);
  assert.ok(project.astFilesParsed > 0);
});

test("rankProjectPaths selects the health route for a health-route objective", () => {
  const paths = [
    "ARCHITECTURE.md",
    "backend/db/schema.ts",
    "backend/http/health/route.ts",
    "frontend/src/app/page.tsx",
  ];

  const ranked = rankProjectPaths(paths, {
    objective: "change the health route",
    plan: [],
    acceptanceCriteria: [],
    memoryReferences: [],
  });

  assert.equal(ranked[0], "backend/http/health/route.ts");
});

test("rankProjectPaths prioritizes literal paths and files cited by retrieved memories", () => {
  const ranked = rankProjectPaths([
    "backend/vortex/requirements-engine.ts",
    "backend/vortex/audit-engine.ts",
    "backend/vortex/quality-engine.ts",
  ], {
    objective: "change backend/vortex/requirements-engine.ts",
    plan: [],
    acceptanceCriteria: [],
    memoryReferences: ["Earlier run recorded this decision in backend/vortex/audit-engine.ts."],
  });

  assert.deepEqual(ranked.slice(0, 2), [
    "backend/vortex/requirements-engine.ts",
    "backend/vortex/audit-engine.ts",
  ]);
});
