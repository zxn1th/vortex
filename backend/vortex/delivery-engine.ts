import { aegisReportSchema } from "./contracts";
import type { AegisReport } from "./contracts";
import type { EngineeringRunRecord } from "./types";

export function buildAegisReport(run: EngineeringRunRecord): AegisReport {
  const unfinished = run.technicalPlan
    .filter((item) => item.status !== "complete")
    .map((item) => `${item.title}: ${item.detail}`);
  const deliverables =
    run.status === "delivered"
      ? ["Engineering evidence report", "Release checklist"]
      : [];
  const report = {
    technical_plan: run.technicalPlan,
    execution_status: run.status,
    modified_files: run.modifiedFiles,
    test_evidence: run.testEvidence,
    quality_gate_scores: run.qualityScores,
    risks: run.risks,
    deliverables,
    remaining_work: unfinished.length > 0 ? unfinished : ["No remaining work was recorded."],
  };
  return aegisReportSchema.parse(report);
}
