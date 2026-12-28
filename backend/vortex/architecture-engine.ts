import type { AegisInbound } from "./contracts";
import type { ProjectSnapshot } from "./project-intelligence";

export type TechnicalPlanItem = {
  id: string;
  title: string;
  detail: string;
  status: "complete" | "active" | "queued" | "blocked";
};

export function buildTechnicalPlan(
  input: AegisInbound,
  project: ProjectSnapshot,
): TechnicalPlanItem[] {
  const criteriaText =
    input.acceptance_criteria.length > 0
      ? `${input.acceptance_criteria.length} explicit acceptance criteria recorded.`
      : "No explicit acceptance criteria supplied; verify against the stated objective before delivery.";

  return [
    {
      id: "requirements",
      title: "Requirement comprehension",
      detail: `${input.constraints.length} constraints and ${input.acceptance_criteria.length} acceptance criteria captured. ${criteriaText}`,
      status: "complete",
    },
    {
      id: "repository",
      title: "Repository intelligence",
      detail: `Indexed ${project.filesIndexed} files; parsed ${project.astFilesParsed} JavaScript/TypeScript files with Tree-sitter. ${project.branch ? `Git branch: ${project.branch}.` : "Git metadata unavailable."}`,
      status: project.parserAvailable ? "complete" : "active",
    },
    {
      id: "architecture",
      title: "Architecture and impact plan",
      detail: `Route to the ${input.mode ?? "selected"} workflow, preserve the current project contracts, and review ${project.dependencyEdges} observed import edges before changing code.`,
      status: "active",
    },
    {
      id: "implementation",
      title: "Incremental implementation",
      detail: "No source edits yet. Stage search/replace patches with rationale; they are validated, diffed, and applied atomically under a rollback snapshot once the autonomy gate allows.",
      status: "queued",
    },
    {
      id: "verification",
      title: "Independent verification",
      detail: "Run relevant tests and runtime checks, then attach raw command status and evidence. No task-specific tests have run yet.",
      status: "queued",
    },
    {
      id: "delivery",
      title: "Evidence-backed delivery",
      detail: "Return changed-file inventory, quality-gate scores, blockers, and the AEGIS report only after the release checklist is evidenced.",
      status: "queued",
    },
  ];
}
