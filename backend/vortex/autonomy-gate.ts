import type { EngineeringRunRecord } from "./types";

export type GateDecision = { allowed: true } | { allowed: false; reason: string; httpStatus: 403 | 409 };

/**
 * Decides whether patches may be written for a run.
 *  - Any open clarification request blocks execution.
 *  - ASSISTED and CRITICAL require a recorded human approval.
 *  - AUTONOMOUS may execute staged patches within the sandbox boundary.
 */
export function canApplyPatches(run: EngineeringRunRecord, approvedRevision: boolean): GateDecision {
  if (run.status === "delivered") {
    return { allowed: false, httpStatus: 409, reason: "Delivered runs are immutable and cannot apply patches." };
  }
  if (run.clarificationRequest) {
    return { allowed: false, httpStatus: 409, reason: "An open clarification request blocks execution. Resolve it first." };
  }
  if (run.stagedPatches.length === 0) {
    return { allowed: false, httpStatus: 409, reason: "No patches are staged for this run." };
  }
  if (run.snapshotId) {
    return { allowed: false, httpStatus: 409, reason: "An applied snapshot already exists. Roll back before applying another batch." };
  }
  if (run.stagedPatches.some((patch) => patch.operation === "delete") && !approvedRevision) {
    return { allowed: false, httpStatus: 403, reason: "File deletion always requires explicit human approval of the staged revision." };
  }
  if (run.autonomyLevel !== "AUTONOMOUS" && !approvedRevision) {
    return {
      allowed: false,
      httpStatus: 403,
      reason: `${run.autonomyLevel} runs require a recorded human approval before any file is written.`,
    };
  }
  return { allowed: true };
}
