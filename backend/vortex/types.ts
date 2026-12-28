export type EngineeringRunRecord = {
  id: string;
  objective: string;
  mode: string;
  autonomyLevel: string;
  status: string;
  currentStage: string;
  progress: number;
  currentDepartment: string;
  input: Record<string, unknown>;
  technicalPlan: Array<{ id: string; title: string; detail: string; status: string }>;
  acceptanceCriteria: string[];
  modifiedFiles: string[];
  testEvidence: Array<Record<string, unknown>>;
  qualityScores: Record<string, number | null>;
  risks: string[];
  clarificationRequest: {
    question: string;
    reason: string;
    requiresExplicitApproval: boolean;
  } | null;
  approvalRequired: boolean;
  stagedPatches: Array<{
    filePath: string;
    operation: "modify" | "create" | "delete";
    searchBlock?: string;
    replaceBlock: string;
    rationale: string;
  }>;
  snapshotId: string | null;
  humanApprovedAt: Date | null;
  blockers: Array<{ item: number; reason: string }>;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type AuditEventRecord = {
  id: number;
  runId: string | null;
  category: string;
  message: string;
  payload: Record<string, unknown>;
  createdAt: Date;
};
