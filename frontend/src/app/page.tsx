'use client';

import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Braces,
  Brain,
  Check,
  ChevronDown,
  CircleDot,
  Clock3,
  Command,
  Cpu,
  Database,
  FileCode2,
  FolderKanban,
  GitBranch,
  Globe2,
  HardDrive,
  Layers3,
  LockKeyhole,
  MessageSquareText,
  MoreHorizontal,
  Network,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  TriangleAlert,
  Workflow,
  Zap,
} from "lucide-react";
import type { CSSProperties, FormEvent, KeyboardEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Mode = "EXISTING" | "NEW" | "DEBUG" | "INFRA" | "AUDIT";
type Autonomy = "ASSISTED" | "AUTONOMOUS" | "CRITICAL";
type RunStatus = {
  id: string;
  objective: string;
  mode: string;
  autonomyLevel: string;
  status: string;
  currentStage: string;
  progress: number;
  currentDepartment: string;
  technicalPlan: Array<{ id: string; title: string; detail: string; status: string }>;
  acceptanceCriteria: string[];
  modifiedFiles: string[];
  testEvidence: Array<Record<string, unknown>>;
  qualityScores: Record<string, number | null>;
  risks: string[];
  clarificationRequest: { question: string; reason: string; requiresExplicitApproval: boolean } | null;
  approvalRequired: boolean;
  stagedPatches: FilePatch[];
  snapshotId: string | null;
  humanApprovedAt: string | null;
  blockers: Array<{ item: number; reason: string }>;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
};
type FilePatch = { filePath: string; operation: "modify" | "create" | "delete"; searchBlock?: string; replaceBlock: string; rationale: string };
type DiffLine = { type: "context" | "removed" | "added"; text: string };
type PatchPreview = { filePath: string; operation: string; rationale: string; ok: boolean; error: string | null; addedLines: number; removedLines: number; diff: DiffLine[] };
type StagedReview = { runId: string; revision: { id: string; digest: string }; previews: PatchPreview[] };
type AuditEvent = {
  id: number;
  runId: string | null;
  category: string;
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
};
type ProjectSnapshot = {
  rootName: string;
  filesIndexed: number;
  sourceFiles: number;
  astFilesParsed: number;
  symbolCount: number;
  dependencyEdges: number;
  parseErrors: number;
  branch: string | null;
  workingTreeChanges: number | null;
  languageCounts: Record<string, number>;
  topModules: Array<{ name: string; count: number }>;
  sampleFiles: string[];
  parserAvailable: boolean;
  truncated: boolean;
  scanningMs: number;
  indexedAt: string;
};
type DashboardSnapshot = {
  ok: boolean;
  updatedAt: string;
  project: ProjectSnapshot;
  runs: RunStatus[];
  latestRun: RunStatus | null;
  events: AuditEvent[];
  departments: Array<{ id: string; shortName: string; name: string; description: string; state: string }>;
  qualityGates: Array<{ key: string; label: string; score: number | null; status: string }>;
  checklist: Array<{ id: number; label: string; status: "passed" | "failed" | "pending" | "blocked"; blocker?: string }>;
  readiness: { passed: number; failed: number; blocked: number; pending: number; percentage: number; deliverable: boolean };
  integrations: {
    database: string;
    treeSitter: string;
    modelProvider: { provider: string; available: boolean; configured: boolean; baseUrl: string; model: string | null; models: string[]; error: string | null };
    ollama: { available: boolean; configured: boolean; baseUrl: string; model: string | null; models: string[]; error: string | null };
    githubSearch: string;
  };
  metrics: {
    filesIndexed: number;
    sourceFiles: number;
    testsPassed: number;
    checksRecorded: number;
    contextUtilizationPercent: number | null;
    modelTokensPerSecond: number | null;
    activeRuns: number;
    totalRuns: number;
    deliveredRuns: number;
    filesModified: number;
    activeSnapshots: number;
    recentApplyEvents: number;
    modelUsage: { calls: number; promptTokens: number; completionTokens: number; totalTokens: number };
  };
};
type ConsoleMessage = { role: "user" | "assistant" | "system"; content: string; meta?: string; error?: boolean };
type GitHubResult = { fullName: string; description: string | null; url: string; stars: number; language: string | null; license: string | null };

const MODE_OPTIONS: Array<{ id: Mode; label: string }> = [
  { id: "EXISTING", label: "Existing" },
  { id: "NEW", label: "New" },
  { id: "DEBUG", label: "Debug" },
  { id: "INFRA", label: "Infra" },
  { id: "AUDIT", label: "Audit" },
];
const LIFECYCLE_STAGES = ["THINK", "PLAN", "EXECUTE", "TEST", "VERIFY", "DELIVER"] as const;
const QUALITY_GATE_NAMES = ["Functionality", "Correctness", "Reliability", "Security", "Performance", "Maintainability"];

function formatTime(value: string | Date) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatRelative(value: string | Date) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function formatStatus(value: string) {
  const labels: Record<string, string> = {
    awaiting_approval: "awaiting approval",
    plan_ready: "plan ready · no edits",
    verification_recorded: "verification recorded",
    verification_failed: "verification failed",
    clarified_plan_ready: "clarified · plan ready",
    approval_recorded: "authorized · apply unlocked",
    plan_approved: "plan approved · apply unlocked",
    patches_staged: "patches staged · not written",
    patches_applied: "patches applied · snapshot ready",
    rolled_back: "rolled back",
    delivered: "delivered",
  };
  return labels[value] ?? value.replaceAll("_", " ");
}

function categoryTone(category: string) {
  if (/verified|passed|connected|created|indexed/.test(category)) return "success";
  if (/failed|error|critical/.test(category)) return "error";
  if (/clarification|blocked|unavailable/.test(category)) return "warning";
  return "";
}

function departmentIcon(id: string) {
  const size = 12;
  switch (id) {
    case "engineering-core": return <Workflow size={size} />;
    case "requirements-lab": return <Command size={size} />;
    case "architecture-lab": return <Layers3 size={size} />;
    case "frontend-engineering": return <FileCode2 size={size} />;
    case "backend-engineering": return <Terminal size={size} />;
    case "database-engineering": return <Database size={size} />;
    case "ai-ml-engineering": return <Brain size={size} />;
    case "devops-engineering": return <FolderKanban size={size} />;
    case "security-engineering": return <LockKeyhole size={size} />;
    case "testing-laboratory": return <ShieldCheck size={size} />;
    case "performance-laboratory": return <Zap size={size} />;
    default: return <MessageSquareText size={size} />;
  }
}

function lifecycleForRun(run: RunStatus | null) {
  if (!run) return LIFECYCLE_STAGES.map((name) => ({ name, state: "queued", detail: "awaiting objective" }));
  if (run.status === "blocked") {
    return LIFECYCLE_STAGES.map((name, index) => ({
      name,
      state: index === 0 ? "blocked" : "queued",
      detail: index === 0 ? "clarification required" : "not started",
    }));
  }
  if (run.status === "delivered") {
    return LIFECYCLE_STAGES.map((name) => ({ name, state: "done", detail: "evidenced" }));
  }
  const stageIndex: Record<string, number> = {
    patches_staged: 2,
    patches_applied: 3,
    verification_recorded: 4,
    verification_failed: 4,
  };
  const current = stageIndex[run.status];
  if (current !== undefined) {
    const failed = run.status === "verification_failed";
    const details = ["objective understood", "plan captured", run.status === "patches_staged" ? "staged · not written" : `${run.modifiedFiles.length} file(s) written`, "evidence collection", failed ? "checks failed · roll back?" : "evidence recorded", "checklist gate"];
    return LIFECYCLE_STAGES.map((name, index) => ({
      name,
      state: index < current ? "done" : index === current ? (failed ? "blocked" : "active") : "queued",
      detail: index <= current ? details[index] : "not started",
    }));
  }
  return LIFECYCLE_STAGES.map((name, index) => ({
    name,
    state: index === 0 ? "done" : index === 1 ? "active" : "queued",
    detail: index === 0 ? "objective understood" : index === 1 ? "technical plan" : "not started",
  }));
}

function VortexMark() {
  return (
    <svg viewBox="0 0 32 32" width="20" height="20" fill="none" aria-hidden="true">
      <path d="M4 10.5 16 4l12 6.5v11L16 28 4 21.5v-11Z" stroke="currentColor" strokeWidth="1.25" />
      <path d="m9 12.5 7-4 7 4-7 4-7-4Z" stroke="currentColor" strokeWidth="1.2" />
      <path d="M16 16.5v7m-7-11v7l7 4m7-11v7l-7 4" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export default function HomePage() {
  const [overview, setOverview] = useState<DashboardSnapshot | null>(null);
  const [apiError, setApiError] = useState("");
  const [needsOperator, setNeedsOperator] = useState(false);
  const [operatorBusy, setOperatorBusy] = useState(false);
  const [operatorError, setOperatorError] = useState("");
  const [mode, setMode] = useState<Mode>("EXISTING");
  const [autonomy, setAutonomy] = useState<Autonomy>("ASSISTED");
  const [objective, setObjective] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [approvingPlan, setApprovingPlan] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [activeActivityTab, setActiveActivityTab] = useState<"AUDIT" | "AST" | "GIT">("AUDIT");
  const [chatInput, setChatInput] = useState("");
  const [consoleMessages, setConsoleMessages] = useState<ConsoleMessage[]>([]);
  const [chatSending, setChatSending] = useState(false);
  const [reactMode, setReactMode] = useState(false);
  const [clarificationResponse, setClarificationResponse] = useState("");
  const [clarifying, setClarifying] = useState(false);
  const [githubSearchOpen, setGithubSearchOpen] = useState(false);
  const [githubQuery, setGithubQuery] = useState("");
  const [githubLoading, setGithubLoading] = useState(false);
  const [githubResults, setGithubResults] = useState<GitHubResult[]>([]);
  const [githubError, setGithubError] = useState("");
  const [streamCursor, setStreamCursor] = useState<number | null>(null);
  const [patchDraft, setPatchDraft] = useState<FilePatch>({ filePath: "", operation: "modify", searchBlock: "", replaceBlock: "", rationale: "" });
  const [patchQueue, setPatchQueue] = useState<FilePatch[]>([]);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [previews, setPreviews] = useState<PatchPreview[]>([]);
  const [stagedReview, setStagedReview] = useState<StagedReview | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [fileView, setFileView] = useState<{ filePath: string; content: string; lines: number } | null>(null);
  const [executionBusy, setExecutionBusy] = useState<"" | "read" | "stage" | "apply" | "rollback" | "deliver">("");
  const [executionError, setExecutionError] = useState("");
  const [blockerNotes, setBlockerNotes] = useState<Record<number, string>>({});

  const commandInput = useRef<HTMLInputElement>(null);
  const consoleViewport = useRef<HTMLDivElement>(null);
  const reactSessionId = useRef("");
  const hadOperatorSession = useRef(false);

  const [toast, setToast] = useState("");

  const refreshOverview = useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const response = await fetch("/api/v1/overview", { cache: "no-store" });
      if (response.status === 401) {
        if (hadOperatorSession.current) window.location.reload();
        setNeedsOperator(true);
        setOverview(null);
        setStreamCursor(null);
        setApiError("");
        return;
      }
      const payload = (await response.json()) as DashboardSnapshot & { code?: string; error?: string };
      if (payload.code === "operator_disabled") {
        if (hadOperatorSession.current) window.location.reload();
        setNeedsOperator(false);
        setOverview(null);
        setStreamCursor(null);
      }
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Unable to connect to VORTEX.");
      hadOperatorSession.current = true;
      setNeedsOperator(false);
      setOverview(payload);
      setApiError("");
      setStreamCursor((current) => current ?? payload.events[0]?.id ?? 0);
    } catch (error) {
      setApiError(error instanceof Error ? error.message : "VORTEX API is unavailable.");
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  async function updateOperatorSession(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const form = event?.currentTarget;
    const body = form ? JSON.stringify({ token: new FormData(form).get("operator-token") }) : undefined;
    form?.reset();
    setOperatorBusy(true);
    setOperatorError("");
    try {
      const response = await fetch("/api/v1/operator/session", {
        method: form ? "POST" : "DELETE",
        ...(form && { body, headers: { "Content-Type": "application/json" } }),
      });
      if (!response.ok) {
        const payload = await response.json() as { error?: string };
        throw new Error(payload.error || "Could not update the operator session.");
      }
      if (form) await refreshOverview();
      else window.location.reload();
    } catch (error) {
      setOperatorError(error instanceof Error ? error.message : "Could not update the operator session.");
    } finally {
      setOperatorBusy(false);
    }
  }

  useEffect(() => {
    const initialFetch = window.setTimeout(() => void refreshOverview(), 0);
    const interval = window.setInterval(() => void refreshOverview(), 15_000);
    return () => {
      window.clearTimeout(initialFetch);
      window.clearInterval(interval);
    };
  }, [refreshOverview]);

  useEffect(() => {
    if (streamCursor === null) return;
    const source = new EventSource(`/api/v1/aegis/events?after=${streamCursor}`);
    let refreshTimer: number | undefined;
    const onAudit = () => {
      if (refreshTimer) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void refreshOverview(), 320);
    };
    source.addEventListener("audit", onAudit);
    return () => {
      source.removeEventListener("audit", onAudit);
      source.close();
      if (refreshTimer) window.clearTimeout(refreshTimer);
    };
  }, [streamCursor, refreshOverview]);

  const persistedConsoleMessages = useMemo<ConsoleMessage[]>(
    () =>
      (overview?.events ?? [])
        .filter((event) => event.category === "console.user" || event.category === "console.assistant")
        .slice()
        .reverse()
        .map((event) => ({
          role: event.category === "console.user" ? ("user" as const) : ("assistant" as const),
          content: event.message,
          meta: event.category === "console.assistant" ? String(event.payload.model ?? "Ollama local") : undefined,
        })),
    [overview?.events],
  );
  const visibleConsoleMessages = consoleMessages.length > 0 ? consoleMessages : persistedConsoleMessages;

  useEffect(() => {
    const element = consoleViewport.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [visibleConsoleMessages]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 4_500);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const latestRun = overview?.latestRun ?? null;
  const reviewRunId = latestRun && latestRun.stagedPatches.length > 0 && !latestRun.snapshotId &&
    latestRun.status !== "delivered" && latestRun.status !== "rolled_back" ? latestRun.id : null;
  const reviewUpdatedAt = reviewRunId ? latestRun?.updatedAt : null;
  const currentReview = stagedReview?.runId === reviewRunId ? stagedReview : null;
  const visiblePreviews = previews.length ? previews : currentReview?.previews ?? [];
  const reviewedRevision = previews.length ? null : currentReview?.revision;

  useEffect(() => {
    if (!reviewRunId) return;
    const abort = new AbortController();
    void fetch(`/api/v1/execution/stage?run_id=${encodeURIComponent(reviewRunId)}`, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        const payload = await response.json() as StagedReview & { error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not load the staged diff.");
        if (!abort.signal.aborted) {
          setStagedReview(payload);
          setReviewError("");
        }
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) {
          setStagedReview(null);
          setReviewError(error instanceof Error ? error.message : "Could not load the staged diff.");
        }
      });
    return () => abort.abort();
  }, [reviewRunId, reviewUpdatedAt]);
  const lifecycle = useMemo(() => lifecycleForRun(latestRun), [latestRun]);
  const repo = overview?.project;
  const ollama = overview?.integrations.ollama;
  const modelProvider = overview?.integrations.modelProvider;
  const events = overview?.events ?? [];
  const consoleModelAvailable = Boolean(modelProvider?.available && modelProvider.model);
  const sourceFileCount = overview?.metrics.sourceFiles ?? 0;
  const filledBlocks = Math.min(40, Math.round(sourceFileCount / 5));

  async function dispatchObjective(event?: FormEvent) {
    event?.preventDefault();
    const requestObjective = objective.trim();
    if (requestObjective.length < 8 || dispatching) return;
    setDispatching(true);
    try {
      const response = await fetch("/api/v1/aegis/delegate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          objective: requestObjective,
          specifications: {},
          constraints: [],
          autonomy_level: autonomy,
          permissions: ["repository:read", "audit:write"],
          acceptance_criteria: [],
          context_Payload: { source: "vortex-command-center" },
          mode,
        }),
      });
      const payload = (await response.json()) as { run?: RunStatus; error?: string };
      if (!response.ok || !payload.run) throw new Error(payload.error || "Objective dispatch failed.");
      setObjective("");
      setToast(payload.run.clarificationRequest ? "Clarification required — no execution started." : "Plan captured. No source edits have been made.");
      await refreshOverview();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Objective dispatch failed.");
    } finally {
      setDispatching(false);
    }
  }

  async function approvePlan() {
    if (!latestRun || !reviewedRevision || approvingPlan) return;
    const confirmed = window.confirm(
      "Approve this staged patch batch after reviewing its diff? Approval unlocks applying these patches under a rollback snapshot.",
    );
    if (!confirmed) return;
    setApprovingPlan(true);
    try {
      const response = await fetch("/api/v1/aegis/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ run_id: latestRun.id, approved: true, revision_id: reviewedRevision.id, revision_digest: reviewedRevision.digest }),
      });
      const payload = (await response.json()) as { error?: string; executionStarted?: boolean };
      if (!response.ok) throw new Error(payload.error || "Plan approval could not be recorded.");
      setToast("Patch batch approved. It can now be applied under snapshot protection.");
      await refreshOverview();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Plan approval could not be recorded.");
    } finally {
      setApprovingPlan(false);
    }
  }

  async function runVerification() {
    if (verifying) return;
    setVerifying(true);
    try {
      const response = await fetch("/api/v1/verification", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(latestRun ? { run_id: latestRun.id } : {}),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        note?: string;
        error?: string;
        evidence?: Array<{ action: string; ok: boolean; exitCode: number; durationMs: number; stdout: string; stderr: string }>;
      };
      if (!response.ok && response.status !== 422) throw new Error(payload.error || "Verification could not run.");
      const failed = (payload as { failedKinds?: string[] }).failedKinds ?? [];
      setToast(payload.ok ? `Verification passed ${payload.evidence?.length ?? 0} checks.` : `Verification failed: ${failed.join(", ") || "see audit log"}. Consider rollback.`);
      setActiveActivityTab("AUDIT");
      await refreshOverview();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Verification could not run.");
    } finally {
      setVerifying(false);
    }
  }

  async function executionRequest<T>(url: string, body: unknown, busy: typeof executionBusy): Promise<T | null> {
    if (executionBusy) return null;
    setExecutionBusy(busy);
    setExecutionError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const payload = (await response.json()) as T & { error?: string; previews?: PatchPreview[]; unresolved?: Array<{ id: number; label: string }> };
      if (!response.ok) {
        if (payload.previews) setPreviews(payload.previews);
        const unresolved = payload.unresolved?.map((item) => `#${item.id} ${item.label}`).join(", ");
        throw new Error(unresolved ? `${payload.error} Unresolved: ${unresolved}` : payload.error || "Request failed.");
      }
      await refreshOverview();
      return payload;
    } catch (error) {
      setExecutionError(error instanceof Error ? error.message : "Request failed.");
      return null;
    } finally {
      setExecutionBusy("");
    }
  }

  async function readFileForPatch() {
    const relativePath = patchDraft.filePath.trim();
    if (!relativePath || executionBusy) return;
    setExecutionBusy("read");
    setExecutionError("");
    try {
      const response = await fetch(`/api/v1/execution/file?path=${encodeURIComponent(relativePath)}`, { cache: "no-store" });
      const payload = (await response.json()) as { filePath: string; content: string; lines: number; error?: string };
      if (!response.ok) throw new Error(payload.error || "File could not be read.");
      setFileView(payload);
    } catch (error) {
      setExecutionError(error instanceof Error ? error.message : "File could not be read.");
    } finally {
      setExecutionBusy("");
    }
  }

  function queuePatch() {
    const draft = { ...patchDraft, filePath: patchDraft.filePath.trim(), rationale: patchDraft.rationale.trim() };
    if (!draft.filePath || draft.rationale.length < 8 || (draft.operation === "modify" && !draft.searchBlock)) {
      setExecutionError("A patch needs a file path, a rationale (8+ chars), and a search block for modify operations.");
      return;
    }
    if (draft.operation !== "modify") delete draft.searchBlock;
    if (draft.operation === "delete") draft.replaceBlock = "";
    setPatchQueue((current) => [...current, draft]);
    setPatchDraft({ filePath: "", operation: "modify", searchBlock: "", replaceBlock: "", rationale: "" });
    setExecutionError("");
  }

  async function stageQueuedPatches() {
    if (!latestRun || patchQueue.length === 0) return;
    const result = await executionRequest<StagedReview>("/api/v1/execution/stage", { run_id: latestRun.id, patches: patchQueue }, "stage");
    if (result) {
      setStagedReview(result);
      setPreviews([]);
      setReviewError("");
      setPatchQueue([]);
      setToast(`${result.previews.length} patch(es) staged. Nothing written yet.`);
    }
  }

  async function generatePatchProposal() {
    if (!latestRun || proposalBusy || executionBusy) return;
    setProposalBusy(true);
    setExecutionError("");
    try {
      const response = await fetch("/api/v1/execution/propose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ run_id: latestRun.id }),
      });
      const payload = (await response.json()) as { ok?: boolean; summary?: string; patches?: FilePatch[]; previews?: PatchPreview[]; errors?: string[]; error?: string; provider?: string; model?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || payload.errors?.join("; ") || "Model patch proposal could not be validated.");
      }
      setPatchQueue(payload.patches ?? []);
      setPreviews(payload.previews ?? []);
      setToast(`Drafted ${payload.patches?.length ?? 0} patch(es) with ${payload.provider} · ${payload.model}. Review the diff before staging.`);
    } catch (error) {
      setExecutionError(error instanceof Error ? error.message : "Model patch proposal failed.");
    } finally {
      setProposalBusy(false);
    }
  }

  async function applyStagedPatches() {
    if (!latestRun || !reviewedRevision) return;
    const deletions = latestRun.stagedPatches.filter((patch) => patch.operation === "delete").length;
    const confirmed = window.confirm(`Apply ${latestRun.stagedPatches.length} staged patch(es) to the workspace? A rollback snapshot is created first.${deletions ? ` This includes ${deletions} reversible file deletion(s); rollback restores them.` : ""}`);
    if (!confirmed) return;
    const result = await executionRequest<{ snapshotId: string; modifiedFiles: string[] }>("/api/v1/execution/apply", {
      run_id: latestRun.id, confirm: true, revision_id: reviewedRevision.id, revision_digest: reviewedRevision.digest,
    }, "apply");
    if (result) setToast(`${result.modifiedFiles.length} file(s) written · snapshot ${result.snapshotId.slice(0, 8)}. Run verification next.`);
  }

  async function rollbackRun() {
    if (!latestRun) return;
    const reason = window.prompt("Reason for rollback (recorded in the audit log):", "Verification failed");
    if (!reason || reason.trim().length < 4) return;
    const result = await executionRequest<{ restoredFiles: string[]; removedFiles: string[] }>("/api/v1/execution/rollback", { run_id: latestRun.id, reason: reason.trim() }, "rollback");
    if (result) {
      setPreviews([]);
      setStagedReview(null);
      setToast(`Rolled back: ${result.restoredFiles.length} restored, ${result.removedFiles.length} removed.`);
    }
  }

  async function deliverRun() {
    if (!latestRun || !overview) return;
    const requirementsSatisfied = window.confirm("Confirm the acceptance criteria are satisfied based on the recorded evidence? Cancel to record them as NOT satisfied.");
    const blockers = overview.checklist
      .filter((item) => item.status !== "passed" && (blockerNotes[item.id] ?? "").trim().length >= 4)
      .map((item) => ({ item: item.id, reason: blockerNotes[item.id].trim() }));
    const result = await executionRequest<{ readiness: { passed: number; blocked: number } }>("/api/v1/aegis/deliver", { run_id: latestRun.id, requirements_satisfied: requirementsSatisfied, blockers }, "deliver");
    if (result) setToast(`Delivered with ${result.readiness.passed}/10 evidenced and ${result.readiness.blocked} documented blocker(s).`);
  }

  async function respondToClarification(approve = false) {
    if (!latestRun || clarifying) return;
    if (latestRun.approvalRequired && approve) {
      const confirmed = window.confirm(
        "Authorize this critical plan to proceed to patch review? No file will be written until a staged patch batch is separately approved and applied.",
      );
      if (!confirmed) return;
    }
    if (!approve && !clarificationResponse.trim()) return;
    setClarifying(true);
    try {
      const response = await fetch("/api/v1/aegis/clarify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          run_id: latestRun.id,
          ...(approve ? { approved: true } : { response: clarificationResponse.trim() }),
        }),
      });
      const payload = (await response.json()) as { error?: string; status?: string; operationExecuted?: boolean };
      if (!response.ok) throw new Error(payload.error || "Clarification could not be recorded.");
      setClarificationResponse("");
      setToast(approve ? "Critical plan authorized. Staged patches still require separate review and approval before Apply." : "Clarification recorded. Execution remains paused.");
      await refreshOverview();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Clarification could not be recorded.");
    } finally {
      setClarifying(false);
    }
  }

  async function submitConsoleMessage() {
    const message = chatInput.trim();
    if (!message || chatSending) return;
    setChatInput("");
    setConsoleMessages((current) => [...current, { role: "user", content: message }]);
    setChatSending(true);
    try {
      if (reactMode) {
        if (!latestRun) throw new Error("Start or select an engineering run before using ReAct patch mode.");
        const sessionId = reactSessionId.current || globalThis.crypto.randomUUID();
        reactSessionId.current = sessionId;
        const history = visibleConsoleMessages
          .filter((item) => item.role === "user" || item.role === "assistant")
          .slice(-12)
          .map((item) => ({ role: item.role, content: item.content }));
        let answer = "";
        let streamError = "";
        let proposedPatches: FilePatch[] = [];
        const proposalPreviews: PatchPreview[] = [];
        const updateReActAnswer = (content: string) => {
          setConsoleMessages((current) => {
            const lastIndex = current.length - 1;
            const last = current[lastIndex];
            if (last?.role === "assistant" && last.meta === "VORTEX ReAct") {
              const updated = [...current];
              updated[lastIndex] = { ...last, content };
              return updated;
            }
            return [...current, { role: "assistant", content, meta: "VORTEX ReAct" }];
          });
        };
        updateReActAnswer("");

        const response = await fetch("/api/v1/chat/stream", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message, sessionId, run_id: latestRun.id, history }),
        });
        if (!response.ok) {
          const payload = await response.json() as { error?: string };
          throw new Error(payload.error || "The ReAct stream could not start.");
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("The ReAct response did not include a readable stream.");
        const decoder = new TextDecoder();
        let buffered = "";
        const consumeFrame = (frame: string) => {
          const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
          if (!dataLine) return;
          const event = JSON.parse(dataLine.slice(5).trim()) as {
            kind: string;
            text?: string;
            errorMessage?: string;
            preview?: PatchPreview;
            proposedPatches?: FilePatch[];
          };
          if (event.kind === "text-delta") {
            answer += event.text ?? "";
            updateReActAnswer(answer);
          } else if (event.kind === "code-artifact" && event.preview) {
            proposalPreviews.push(event.preview);
          } else if (event.kind === "done") {
            proposedPatches = event.proposedPatches ?? [];
          } else if (event.kind === "error") {
            streamError = event.errorMessage || "The ReAct agent stopped with an error.";
          }
        };
        while (true) {
          const { value, done } = await reader.read();
          buffered += decoder.decode(value, { stream: !done });
          let boundary = buffered.indexOf("\n\n");
          while (boundary >= 0) {
            consumeFrame(buffered.slice(0, boundary));
            buffered = buffered.slice(boundary + 2);
            boundary = buffered.indexOf("\n\n");
          }
          if (done) break;
        }
        if (buffered.trim()) consumeFrame(buffered);
        if (streamError) throw new Error(streamError);
        if (!answer.trim()) updateReActAnswer(proposedPatches.length ? "Patch proposal ready. Review the diff before staging." : "ReAct run completed without a patch proposal.");
        if (proposedPatches.length) {
          const merged = new Map(patchQueue.map((patch) => [patch.filePath, patch]));
          for (const patch of proposedPatches) merged.set(patch.filePath, patch);
          if (merged.size > 20) throw new Error("This run can stage at most 20 files. Remove queued patches and retry.");
          setPatchQueue([...merged.values()]);
          setPreviews(proposalPreviews);
          setToast(`Prepared ${proposedPatches.length} review-only patch(es). Use STAGE & DIFF to validate them for this run.`);
        }
        await refreshOverview();
        return;
      }

      const response = await fetch("/api/v1/console", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, ...(latestRun ? { run_id: latestRun.id } : {}) }),
      });
      const payload = (await response.json()) as {
        error?: string;
        provider?: string;
        model?: string | null;
        answer?: string;
      };
      if (!response.ok || !payload.answer) throw new Error(payload.error || "The configured model could not answer.");
      setConsoleMessages((current) => [
        ...current,
        { role: "assistant", content: payload.answer!, meta: [payload.provider, payload.model].filter(Boolean).join(" · ") },
      ]);
      await refreshOverview();
    } catch (error) {
      const messageText = error instanceof Error ? error.message : "The configured model could not answer.";
      setConsoleMessages((current) => {
        const lastIndex = current.length - 1;
        const last = current[lastIndex];
        if (reactMode && last?.role === "assistant" && last.meta === "VORTEX ReAct") {
          const updated = [...current];
          updated[lastIndex] = { ...last, content: messageText, error: true };
          return updated;
        }
        return [...current, { role: "system", content: messageText, error: true }];
      });
    } finally {
      setChatSending(false);
    }
  }

  async function searchGitHub(event: FormEvent) {
    event.preventDefault();
    const query = githubQuery.trim();
    if (query.length < 2 || githubLoading) return;
    setGithubLoading(true);
    setGithubError("");
    try {
      const response = await fetch("/api/v1/tools/github-search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, limit: 5 }),
      });
      const payload = (await response.json()) as { repositories?: GitHubResult[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "GitHub search failed.");
      setGithubResults(payload.repositories ?? []);
      await refreshOverview();
    } catch (error) {
      setGithubError(error instanceof Error ? error.message : "GitHub search failed.");
    } finally {
      setGithubLoading(false);
    }
  }

  async function forceReindex() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const response = await fetch("/api/v1/project?refresh=1", { cache: "no-store" });
      if (!response.ok) throw new Error("Repository re-index failed.");
      await refreshOverview();
      setToast("Repository intelligence refreshed.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Repository re-index failed.");
    } finally {
      setRefreshing(false);
    }
  }

  const checklistPassed = overview?.readiness.passed ?? 0;
  const readinessPercent = overview?.readiness.percentage ?? 0;
  const activeQualityCount = overview?.qualityGates.filter((gate) => gate.score !== null).length ?? 0;
  const auditEvents = activeActivityTab === "AUDIT" ? events : [];

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="VORTEX command center home">
          <span className="brand-mark"><VortexMark /></span>
          <span className="brand-copy">
            <span className="brand-name">VORTEX</span>
            <span className="brand-subtitle">ENGINEERING CORE</span>
          </span>
        </a>

        <form className="command-search" onSubmit={dispatchObjective} role="search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={commandInput}
            aria-label="Engineering objective"
            value={objective}
            onChange={(event) => setObjective(event.target.value)}
            placeholder="Input objective or repo path…"
            maxLength={4000}
          />
          <span className="search-shortcut">/</span>
          <button className="dispatch-button" type="submit" disabled={dispatching || objective.trim().length < 8}>
            {dispatching ? <RefreshCw size={11} className="spin-icon" /> : <ArrowRight size={12} />}
            <span>{dispatching ? "SCANNING" : "DISPATCH"}</span>
          </button>
        </form>

        <nav className="mode-switcher" aria-label="Engineering mode">
          {MODE_OPTIONS.map((option) => (
            <button
              type="button"
              key={option.id}
              className={`mode-pill ${mode === option.id ? "active" : ""}`}
              aria-pressed={mode === option.id}
              onClick={() => setMode(option.id)}
            >
              {option.label}
            </button>
          ))}
        </nav>

        <div className="top-controls">
          <label className="select-wrap">
            <span className="sr-only">Autonomy level</span>
            <select className="level-select" value={autonomy} onChange={(event) => setAutonomy(event.target.value as Autonomy)}>
              <option value="ASSISTED">ASSISTED</option>
              <option value="AUTONOMOUS">AUTONOMOUS</option>
              <option value="CRITICAL">CRITICAL</option>
            </select>
            <ChevronDown size={11} />
          </label>
          <div className="connection-pill" title={apiError || "Database-backed AEGIS REST/SSE connection"}>
            <span className={`status-dot ${overview ? "online" : apiError ? "error" : ""}`} />
            <span>AEGIS {overview ? "LINKED" : apiError ? "OFFLINE" : "CONNECTING"}</span>
          </div>
        </div>
      </header>

      <main id="top" className="dashboard">
        <div className="page-heading">
          <div className="heading-left">
            <p className="heading-kicker"><span>01</span><span className="slash">/</span><span>VORTEX · AUTONOMOUS ENGINEERING INTELLIGENCE</span></p>
            <h1 className="page-title">Command center <span>Think · Architect · Engineer · Test · Verify · Deliver</span></h1>
          </div>
          <div className="heading-meta">
            <span className="repo-chip" title={repo?.rootName ?? "Workspace not indexed"}>
              <GitBranch size={12} />
              {repo?.rootName ?? "workspace"}
              {repo?.branch ? <span className="subtle">/ {repo.branch}</span> : null}
            </span>
            <button className="sync-button" type="button" onClick={forceReindex} disabled={refreshing} aria-label="Refresh repository index">
              <RefreshCw size={12} />
              {refreshing ? "INDEXING" : "RE-INDEX"}
            </button>
          </div>
        </div>

        {needsOperator ? (
          <form className="operator-session" onSubmit={updateOperatorSession}>
            <label htmlFor="operator-token">Operator token</label>
            <input id="operator-token" name="operator-token" type="password" autoComplete="off" required />
            <button className="small-action" type="submit" disabled={operatorBusy}>Sign in</button>
          </form>
        ) : overview ? (
          <div className="operator-session">
            <button className="small-action" type="button" disabled={operatorBusy} onClick={() => void updateOperatorSession()}>Sign out</button>
          </div>
        ) : null}
        {operatorError ? <div className="api-error" role="alert"><TriangleAlert size={13} />{operatorError}</div> : null}
        {apiError ? <div className="api-error"><TriangleAlert size={13} />{apiError} · retrying automatically</div> : null}

        <div className="dashboard-grid">
          <section className="card lifecycle-card span-8" aria-labelledby="lifecycle-title">
            <div className="card-head">
              <h2 className="card-heading" id="lifecycle-title"><Workflow size={14} />Engineering lifecycle</h2>
              <div className="card-tools">
                {latestRun ? <span className="mono">RUN {latestRun.id.slice(0, 8).toUpperCase()}</span> : <span>AWAITING OBJECTIVE</span>}
                <MoreHorizontal size={14} />
              </div>
            </div>
            <div className="card-body">
              <div className="pipeline-track" aria-label="THINK through DELIVER lifecycle">
                {lifecycle.map((stage, index) => (
                  <div key={stage.name} className={`pipeline-step ${stage.state}`} title={`${stage.name}: ${stage.detail}`}>
                    <span className="pipeline-icon">
                      {stage.state === "done" ? <Check size={12} /> : stage.state === "blocked" ? <LockKeyhole size={11} /> : index === 0 ? <Brain size={12} /> : index === 1 ? <Layers3 size={12} /> : index === 2 ? <Play size={11} /> : index === 3 ? <CircleDot size={11} /> : index === 4 ? <ShieldCheck size={11} /> : <ArrowUpRight size={11} />}
                    </span>
                    <span className="pipeline-name">{stage.name}</span>
                    <span className="pipeline-detail">{stage.detail}</span>
                  </div>
                ))}
              </div>

              {latestRun ? (
                <div className="run-summary">
                  <div className="run-summary-main">
                    <p className="run-title" title={latestRun.objective}>{latestRun.objective}</p>
                    <div className="run-meta">
                      <span><Clock3 size={10} />{formatRelative(latestRun.createdAt)}</span>
                      <span><Layers3 size={10} />{latestRun.mode}</span>
                      <span><Activity size={10} />{latestRun.currentStage}</span>
                      <span><FileCode2 size={10} />{latestRun.modifiedFiles.length} files changed</span>
                    </div>
                    <div className="progress-track"><div className={`progress-bar ${latestRun.status === "blocked" ? "" : "active"}`} style={{ width: `${latestRun.progress}%` }} /></div>
                  </div>
                  <div className="run-state">
                    <strong className={latestRun.status === "blocked" ? "amber" : latestRun.status === "verification_failed" ? "red" : ""}>{formatStatus(latestRun.status)}</strong>
                    <span>{latestRun.progress}% PLANNED</span>
                  </div>
                </div>
              ) : (
                <div className="empty-state"><div><strong>Execution loop idle</strong>Dispatch an objective to capture requirements, inspect this repository, and produce an evidence-linked plan.</div></div>
              )}

              {latestRun ? (
                <div className="plan-compact">
                  {latestRun.technicalPlan.slice(0, 3).map((item) => (
                    <div className="plan-compact-row" key={item.id}>
                      <span className={`plan-marker ${item.status}`} />
                      <span className="plan-compact-title">{item.title}</span>
                      <span className="plan-compact-status">{item.status}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {latestRun?.clarificationRequest ? (
                <div className="clarification-box">
                  <div className="clarification-question"><TriangleAlert size={12} />{latestRun.clarificationRequest.question}</div>
                  {latestRun.approvalRequired ? (
                    <button className="critical-approval" type="button" onClick={() => void respondToClarification(true)} disabled={clarifying}>
                      <LockKeyhole size={11} />{clarifying ? "RECORDING" : "AUTHORIZE CRITICAL PLAN"}
                    </button>
                  ) : (
                    <form className="clarification-form" onSubmit={(event) => { event.preventDefault(); void respondToClarification(); }}>
                      <input value={clarificationResponse} onChange={(event) => setClarificationResponse(event.target.value)} placeholder="Clarification response…" maxLength={2000} aria-label="Clarification response" />
                      <button className="small-action" type="submit" disabled={clarifying || !clarificationResponse.trim()}><Send size={11} />Resolve</button>
                    </form>
                  )}
                  <span className="clarification-note">This clears the critical plan gate. Staged patches still need a separate review and approval before Apply.</span>
                </div>
              ) : null}

              {latestRun ? (
                <div className="lifecycle-actions">
                  {latestRun.stagedPatches.length > 0 && (latestRun.autonomyLevel !== "AUTONOMOUS" || latestRun.stagedPatches.some((patch) => patch.operation === "delete")) && !latestRun.humanApprovedAt && !latestRun.clarificationRequest && !["delivered", "patches_applied"].includes(latestRun.status) ? (
                    <button className="small-action" type="button" onClick={() => void approvePlan()} disabled={approvingPlan || !reviewedRevision}>
                      {approvingPlan ? <RefreshCw size={11} className="spin-icon" /> : <Check size={11} />}
                      {approvingPlan ? "RECORDING" : "APPROVE PATCHES · UNLOCK APPLY"}
                    </button>
                  ) : null}
                  <button className="small-action" type="button" onClick={() => void runVerification()} disabled={verifying}>
                    {verifying ? <RefreshCw size={11} className="spin-icon" /> : <ShieldCheck size={11} />}
                    {verifying ? "VERIFYING" : "VERIFY WORKSPACE"}
                  </button>
                  {latestRun.snapshotId && latestRun.status !== "delivered" ? (
                    <button className="small-action danger" type="button" onClick={() => void rollbackRun()} disabled={Boolean(executionBusy)}>
                      {executionBusy === "rollback" ? <RefreshCw size={11} className="spin-icon" /> : <TriangleAlert size={11} />}
                      ROLLBACK SNAPSHOT
                    </button>
                  ) : null}
                  {latestRun.status !== "delivered" && !latestRun.clarificationRequest ? (
                    <button className="small-action" type="button" onClick={() => void deliverRun()} disabled={Boolean(executionBusy)}>
                      {executionBusy === "deliver" ? <RefreshCw size={11} className="spin-icon" /> : <ArrowUpRight size={11} />}
                      DELIVER
                    </button>
                  ) : null}
                  <a className="console-link" href={`/api/v1/aegis/report?run_id=${latestRun.id}`} target="_blank" rel="noreferrer"><ArrowUpRight size={11} /> AEGIS REPORT</a>
                  <span className="lifecycle-disclaimer">verify = tsc · eslint · tests · security · db · health · diff audit</span>
                </div>
              ) : null}
            </div>
          </section>

          <section className="card telemetry-card span-4" aria-labelledby="telemetry-title">
            <div className="card-head">
              <h2 className="card-heading" id="telemetry-title"><Cpu size={14} />Project & runtime telemetry</h2>
              <span className="card-label">LIVE SNAPSHOT</span>
            </div>
            <div className="card-body">
              <div className="telemetry-grid">
                <div className="telemetry-metric">
                  <span className="telemetry-label"><FolderKanban size={10} /> Files indexed</span>
                  <span className="telemetry-value">{overview ? overview.metrics.filesIndexed.toLocaleString() : "—"}</span>
                  <span className="telemetry-note">read-only · workspace</span>
                </div>
                <div className="telemetry-metric">
                  <span className="telemetry-label"><Braces size={10} /> AST symbols</span>
                  <span className="telemetry-value">{overview ? overview.project.symbolCount.toLocaleString() : "—"}</span>
                  <span className="telemetry-note">{repo?.astFilesParsed ?? 0} files · Tree-sitter WASM</span>
                </div>
                <div className="telemetry-metric">
                  <span className="telemetry-label"><Check size={10} /> Checks passed</span>
                  <span className="telemetry-value">{overview?.metrics.testsPassed ?? "—"}<small> / {overview?.metrics.checksRecorded ?? 0}</small></span>
                  <span className="telemetry-note">recorded verifier commands</span>
                </div>
                <div className="telemetry-metric">
                  <span className="telemetry-label"><HardDrive size={10} /> Runtime heap</span>
                  <span className="telemetry-value">{overview?.metrics.contextUtilizationPercent == null ? "—" : `${overview.metrics.contextUtilizationPercent}%`}</span>
                  <span className="telemetry-note">Node.js heap · not model context</span>
                </div>
              </div>
              <div className="resource-blocks" aria-label={`${filledBlocks} of 40 source file blocks, one block per five source files`}>
                {Array.from({ length: 40 }, (_, index) => (
                  <span key={index} className={`resource-block ${index < filledBlocks ? index < Math.ceil(filledBlocks * 0.35) ? "green-active" : "active" : ""}`} />
                ))}
              </div>
              <div className="resource-foot">
                <span>{sourceFileCount.toLocaleString()} source files indexed · 5 files / block</span>
                <span title={`${overview?.metrics.modelUsage.promptTokens.toLocaleString() ?? 0} prompt · ${overview?.metrics.modelUsage.completionTokens.toLocaleString() ?? 0} completion tokens across recorded model calls`}>
                  {overview?.metrics.modelUsage.totalTokens.toLocaleString() ?? 0} MODEL TOKENS · {overview?.metrics.modelUsage.calls ?? 0} CALLS · {overview?.metrics.modelTokensPerSecond == null ? "— TOK/S" : `${overview.metrics.modelTokensPerSecond} TOK/S`}
                </span>
              </div>
            </div>
          </section>

          <section className="card departments-card span-4" aria-labelledby="departments-title">
            <div className="card-head">
              <h2 className="card-heading" id="departments-title"><Network size={14} />Department activity</h2>
              <span className="card-label">12 SPECIALISTS</span>
            </div>
            <div className="card-body">
              <div className="department-grid">
                {(overview?.departments ?? []).map((department) => (
                  <div key={department.id} className={`department-item ${department.state}`} title={`${department.name} · ${department.description}`}>
                    <span className="department-icon">{departmentIcon(department.id)}</span>
                    <span className="department-name">{department.shortName}</span>
                    <span className="department-state">{department.state}</span>
                  </div>
                ))}
                {!overview ? Array.from({ length: 12 }, (_, index) => <div className="department-item" key={index}><span className="department-icon"><CircleDot size={11} /></span><span className="department-name">Awaiting</span><span className="department-state">—</span></div>) : null}
              </div>
              <div className="tool-runtime-line">
                <span className="card-label">TOOL RUNTIME</span>
                <span className={`runtime-chip ${repo?.parserAvailable ? "ok" : "offline"}`}><Braces size={10} />AST {repo?.parserAvailable ? "READY" : "—"}</span>
                <span className="runtime-chip"><GitBranch size={10} />GIT READ</span>
                <span className={`runtime-chip ${ollama?.available ? "ok" : "offline"}`}><Brain size={10} />OLLAMA {ollama?.available ? "UP" : "OFF"}</span>
              </div>
            </div>
          </section>

          <section className="card quality-card span-4" aria-labelledby="quality-title">
            <div className="card-head">
              <h2 className="card-heading" id="quality-title"><Activity size={14} />Quality gate distribution</h2>
              <span className="card-label">6 GATES</span>
            </div>
            <div className="card-body">
              <div className="quality-summary">
                <span>{activeQualityCount ? `${activeQualityCount} gates scored from evidence` : "No verified evidence recorded"}</span>
                <strong>{overview ? `${overview.qualityGates.filter((gate) => gate.status === "passed").length}/${QUALITY_GATE_NAMES.length}` : "—/6"}</strong>
              </div>
              <div className="quality-list">
                {(overview?.qualityGates ?? QUALITY_GATE_NAMES.map((label, index) => ({ key: String(index), label, score: null, status: "pending" }))).map((gate) => (
                  <div className="quality-row" key={gate.key}>
                    <span className="quality-name">{gate.label}</span>
                    <div className={`quality-track ${gate.score === null ? "pending" : ""}`}>
                      {gate.score !== null ? <div className={`quality-fill ${gate.score < 70 ? "failed" : ""}`} style={{ width: `${gate.score}%` }} /> : null}
                    </div>
                    <span className={`quality-score ${gate.score === null ? "pending" : ""}`}>{gate.score === null ? "PENDING" : `${gate.score}%`}</span>
                  </div>
                ))}
              </div>
              <div className="quality-legend"><span><i className="legend-square" />EVIDENCED</span><span><i className="legend-square pending" />NOT RUN / NOT SCORED</span></div>
            </div>
          </section>

          <section className="card readiness-card span-4" aria-labelledby="readiness-title">
            <div className="card-head">
              <h2 className="card-heading" id="readiness-title"><CircleDot size={14} />Release readiness</h2>
              <span className="card-label">10-POINT CHECKLIST</span>
            </div>
            <div className="card-body">
              <div className="readiness-top">
                <div className="readiness-ring" style={{ "--progress": `${readinessPercent}%` } as CSSProperties}>
                  <div className="readiness-center"><span className="readiness-percent">{readinessPercent}%</span><span className="readiness-caption">evidenced</span></div>
                </div>
                <div className="readiness-facts">
                  <div className="readiness-fact"><span>Passed</span><strong className="green">{checklistPassed} / 10</strong></div>
                  <div className="readiness-fact"><span>Pending</span><strong>{overview?.readiness.pending ?? 10}</strong></div>
                  <div className="readiness-fact"><span>Failed</span><strong className={(overview?.readiness.failed ?? 0) > 0 ? "red" : ""}>{overview?.readiness.failed ?? 0}</strong></div>
                </div>
              </div>
              <div className="checklist-grid" aria-label="Release checklist status">
                {(overview?.checklist ?? Array.from({ length: 10 }, (_, index) => ({ id: index + 1, label: "Not yet evidenced", status: "pending" as const }))).map((item) => (
                  <span key={item.id} className={`checklist-dot ${item.status}`} title={`${item.id}. ${item.label} — ${item.status}`} aria-label={`${item.id}. ${item.label}: ${item.status}`}>
                    {item.status === "passed" ? <Check size={10} /> : item.status === "failed" ? <TriangleAlert size={9} /> : item.status === "blocked" ? <LockKeyhole size={9} /> : String(item.id).padStart(2, "0")}
                  </span>
                ))}
              </div>
              {latestRun && latestRun.status !== "delivered" && overview?.checklist.some((item) => item.status !== "passed") ? (
                <div className="blocker-list">
                  <span className="card-label">DOCUMENT BLOCKERS BEFORE DELIVERY</span>
                  {overview.checklist.filter((item) => item.status !== "passed").map((item) => (
                    <label key={item.id} className="blocker-row">
                      <span>#{item.id} {item.label}</span>
                      <input value={blockerNotes[item.id] ?? item.blocker ?? ""} onChange={(event) => setBlockerNotes((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="reason (optional)" maxLength={1000} />
                    </label>
                  ))}
                </div>
              ) : null}
              <p className="checklist-note">A deliverable is blocked until every required item is evidenced or documented as a blocker.</p>
            </div>
          </section>

          <section className="card activity-card span-8" aria-labelledby="activity-title">
            <div className="card-head">
              <h2 className="card-heading" id="activity-title"><Terminal size={14} />Execution evidence & repository map</h2>
              <div className="activity-tabs" role="tablist" aria-label="Evidence views">
                {(["AUDIT", "AST", "GIT"] as const).map((tab) => (
                  <button key={tab} role="tab" aria-selected={activeActivityTab === tab} type="button" className={`activity-tab ${activeActivityTab === tab ? "active" : ""}`} onClick={() => setActiveActivityTab(tab)}>{tab}</button>
                ))}
              </div>
            </div>
            <div className="card-body">
              {activeActivityTab === "AUDIT" ? (
                auditEvents.length ? (
                  <div className="log-list">
                    {auditEvents.slice(0, 7).map((event) => (
                      <div className="log-entry" key={event.id}>
                        <span className="log-time">{formatTime(event.createdAt)}</span>
                        <span className="log-content"><i className={`log-type-dot ${categoryTone(event.category)}`} /><span className="log-category">{event.category}</span>{event.message}</span>
                        <span className="log-run">{event.runId ? event.runId.slice(0, 8) : "SYSTEM"}</span>
                      </div>
                    ))}
                  </div>
                ) : <div className="empty-state"><div><strong>No audit events yet</strong>Dispatch an objective or run an allowlisted verification to create traceable evidence.</div></div>
              ) : activeActivityTab === "AST" ? (
                <div className="ast-view">
                  <div className="ast-metrics">
                    <div className="ast-metric"><strong>{repo?.astFilesParsed ?? 0}</strong><span>AST files parsed</span></div>
                    <div className="ast-metric"><strong>{repo?.symbolCount ?? 0}</strong><span>Declarations found</span></div>
                    <div className="ast-metric"><strong>{repo?.dependencyEdges ?? 0}</strong><span>Import edges</span></div>
                    <div className="ast-metric"><strong className={(repo?.parseErrors ?? 0) ? "amber" : ""}>{repo?.parseErrors ?? 0}</strong><span>Files with syntax errors</span></div>
                  </div>
                  <div className="ast-lower">
                    <div className="ast-modules">
                      <span className="card-label">MOST OBSERVED IMPORTS</span>
                      {(repo?.topModules ?? []).length ? repo!.topModules.map((module) => <div className="module-line" key={module.name}><span>{module.name}</span><strong>{module.count}</strong></div>) : <p className="ast-empty">No import edges have been indexed.</p>}
                    </div>
                    <div className="ast-diff-note"><Braces size={15} /><span>No source diff captured</span><small>The indexer is read-only; no files have been edited by a dispatched plan.</small></div>
                  </div>
                </div>
              ) : (
                <div className="git-view">
                  <div className="git-stats">
                    <div><span className="card-label">CURRENT BRANCH</span><strong><GitBranch size={12} />{repo?.branch ?? "not a Git worktree"}</strong></div>
                    <div><span className="card-label">WORKTREE CHANGES</span><strong>{repo?.workingTreeChanges == null ? "unavailable" : repo.workingTreeChanges}</strong></div>
                    <div><span className="card-label">INDEXED FILES</span><strong>{repo?.filesIndexed ?? 0}</strong></div>
                  </div>
                  <span className="card-label git-files-label">INDEX SAMPLE · HIDDEN FILES AND DEPENDENCY TREES EXCLUDED</span>
                  <div className="git-files">{(repo?.sampleFiles ?? []).map((file) => <span key={file}><FileCode2 size={10} />{file}</span>)}</div>
                  <p className="git-note">Git status is read-only. No branch, commit, or diff mutation is enabled.</p>
                </div>
              )}
              <div className="activity-footer">
                <span><span className={`status-dot ${overview ? "online" : ""}`} /> {overview ? "LIVE AUDIT STREAM · SSE" : "CONNECTING"}</span>
                <span>{events.length} RECENT EVENTS · REFRESH {overview ? formatTime(overview.updatedAt) : "—"}</span>
              </div>
            </div>
          </section>

          <section className="card console-card span-4" aria-labelledby="console-title">
            <div className="card-head">
              <h2 className="card-heading" id="console-title"><Sparkles size={14} />VORTEX ↔ AEGIS console</h2>
              <span className="console-indicator" title={modelProvider?.error ?? "Configured model provider status"}>
                <span className={`status-dot ${consoleModelAvailable ? "online" : ""}`} />
                {consoleModelAvailable ? `${modelProvider?.provider.toUpperCase()} · ${modelProvider?.model}` : `${modelProvider?.provider.toUpperCase() ?? "MODEL"} OFFLINE`}
              </span>
            </div>
            <div className="console-messages" ref={consoleViewport} aria-live="polite" aria-label="Engineering console messages">
              {visibleConsoleMessages.length ? visibleConsoleMessages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`console-message ${message.role} ${message.error ? "error" : ""}`}>
                  {message.content}
                  {message.meta ? <small>{message.meta}</small> : null}
                </div>
              )) : (
                <div className="console-empty">
                  {consoleModelAvailable
                    ? "Configured model connected. Ask for engineering reasoning or dispatch a repository objective above."
                    : "The configured model provider is unavailable. Configure Ollama locally or explicitly enable an OpenAI-compatible provider. Task planning, repository indexing, and GitHub search remain available."}
                </div>
              )}
              {chatSending ? <div className="console-message system">{reactMode ? "Running review-only ReAct tools…" : "Consulting configured model…"}</div> : null}
            </div>
            <form className="console-form" onSubmit={(event) => { event.preventDefault(); void submitConsoleMessage(); }}>
              <textarea
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void submitConsoleMessage();
                  }
                }}
                placeholder={reactMode ? "Ask VORTEX to inspect or propose a patch…" : "Ask VORTEX / dispatch context…"}
                aria-label="Message VORTEX model"
                maxLength={4000}
                rows={1}
              />
              <button className="console-send" type="submit" disabled={chatSending || !chatInput.trim()} aria-label="Send console message"><Send size={13} /></button>
            </form>
            <div className="console-compose-tools">
              <span className="console-hint">ENTER TO SEND · SHIFT+ENTER FOR NEWLINE</span>
              <button className={`console-link ${reactMode ? "react-mode-active" : ""}`} type="button" onClick={() => setReactMode((current) => !current)} aria-pressed={reactMode} disabled={!latestRun || Boolean(latestRun?.snapshotId) || Boolean(latestRun?.clarificationRequest) || chatSending} title={latestRun ? "Use sandboxed tools and preview-only patch proposals linked to the active run." : "Start or select an engineering run to enable ReAct patch mode."}>
                <ShieldCheck size={11} /> {reactMode ? "SAFE PATCH MODE" : "REACT PATCH MODE"}
              </button>
              <button className="console-link" type="button" onClick={() => { setGithubSearchOpen((current) => !current); setGithubError(""); }}><GitBranch size={11} /> Open-source search</button>
            </div>
            {githubSearchOpen ? (
              <div className="github-drawer">
                <form className="github-search-form" onSubmit={(event) => void searchGitHub(event)}>
                  <Search size={12} />
                  <input value={githubQuery} onChange={(event) => setGithubQuery(event.target.value)} placeholder="Search public GitHub repositories…" aria-label="GitHub repository query" maxLength={160} />
                  <button type="submit" disabled={githubLoading || githubQuery.trim().length < 2}>{githubLoading ? <RefreshCw size={11} className="spin-icon" /> : <ArrowRight size={11} />}</button>
                </form>
                {githubError ? <p className="github-error">{githubError}</p> : null}
                {githubResults.map((result) => (
                  <a key={result.fullName} className="github-result" href={result.url} target="_blank" rel="noreferrer">
                    <span><strong>{result.fullName}</strong><small>{result.description || "No description"}</small></span>
                    <span className="github-result-meta">★ {result.stars.toLocaleString()}<ArrowUpRight size={10} /></span>
                  </a>
                ))}
                <p className="github-disclaimer"><Globe2 size={10} />Public GitHub REST API · rate limited · no billing</p>
              </div>
            ) : null}
          </section>

          <section className="card execution-card span-12" aria-labelledby="execution-title">
            <div className="card-head">
              <h2 className="card-heading" id="execution-title"><FileCode2 size={14} />Execution engine · staged patches, snapshot apply, rollback</h2>
              <div className="card-tools">
                <span>{latestRun ? `${latestRun.stagedPatches.length} STAGED · ${latestRun.modifiedFiles.length} WRITTEN` : "NO ACTIVE RUN"}</span>
                {latestRun?.snapshotId ? <span className="mono green">SNAPSHOT {latestRun.snapshotId.slice(0, 8)}</span> : null}
              </div>
            </div>
            <div className="card-body execution-body">
              <div className="patch-composer">
                <span className="card-label">COMPOSE PATCH</span>
                <div className="composer-row">
                  <input value={patchDraft.filePath} onChange={(event) => setPatchDraft({ ...patchDraft, filePath: event.target.value })} placeholder="frontend/src/path/to/file.ts" aria-label="Patch file path" maxLength={400} />
                  <select value={patchDraft.operation} onChange={(event) => setPatchDraft({ ...patchDraft, operation: event.target.value as FilePatch["operation"] })} aria-label="Patch operation">
                    <option value="modify">modify</option>
                    <option value="create">create</option>
                    <option value="delete">delete · reversible</option>
                  </select>
                  <button className="small-action" type="button" onClick={() => void readFileForPatch()} disabled={Boolean(executionBusy) || !patchDraft.filePath.trim()}>
                    {executionBusy === "read" ? <RefreshCw size={11} className="spin-icon" /> : <Search size={11} />} READ
                  </button>
                </div>
                {patchDraft.operation === "modify" ? (
                  <textarea value={patchDraft.searchBlock} onChange={(event) => setPatchDraft({ ...patchDraft, searchBlock: event.target.value })} placeholder="Exact, unique search block from the file…" aria-label="Search block" rows={4} spellCheck={false} />
                ) : null}
                {patchDraft.operation !== "delete" ? <textarea value={patchDraft.replaceBlock} onChange={(event) => setPatchDraft({ ...patchDraft, replaceBlock: event.target.value })} placeholder={patchDraft.operation === "create" ? "New file content…" : "Replacement block…"} aria-label="Replacement block" rows={5} spellCheck={false} /> : <p className="muted">The original file is preserved in the rollback snapshot and restored by rollback.</p>}
                <div className="composer-row">
                  <input value={patchDraft.rationale} onChange={(event) => setPatchDraft({ ...patchDraft, rationale: event.target.value })} placeholder="Rationale — which requirement does this serve?" aria-label="Patch rationale" maxLength={1000} />
                  <button className="small-action" type="button" onClick={queuePatch}><Check size={11} /> QUEUE</button>
                </div>
                <div className="composer-actions">
                  <span className="muted mono">{patchQueue.length} queued{patchQueue.length ? `: ${patchQueue.map((patch) => patch.filePath).join(", ")}` : ""}</span>
                  <button className="small-action" type="button" onClick={() => void generatePatchProposal()} disabled={!latestRun || proposalBusy || Boolean(executionBusy) || !modelProvider?.available} title="Generate a validated draft. It will not be staged or applied automatically.">
                    {proposalBusy ? <RefreshCw size={11} className="spin-icon" /> : <Sparkles size={11} />} MODEL DRAFT
                  </button>
                  <button className="small-action" type="button" onClick={() => void stageQueuedPatches()} disabled={!latestRun || patchQueue.length === 0 || Boolean(executionBusy)}>
                    {executionBusy === "stage" ? <RefreshCw size={11} className="spin-icon" /> : <Layers3 size={11} />} STAGE &amp; DIFF
                  </button>
                  <button className="small-action primary" type="button" onClick={() => void applyStagedPatches()} disabled={!latestRun || !reviewedRevision || latestRun.stagedPatches.length === 0 || latestRun.status === "patches_applied" || Boolean(executionBusy) || Boolean(latestRun && (latestRun.autonomyLevel !== "AUTONOMOUS" || latestRun.stagedPatches.some((patch) => patch.operation === "delete")) && !latestRun.humanApprovedAt)} title={latestRun && (latestRun.autonomyLevel !== "AUTONOMOUS" || latestRun.stagedPatches.some((patch) => patch.operation === "delete")) && !latestRun.humanApprovedAt ? "Requires approval of this staged patch batch" : "Apply under snapshot"}>
                    {executionBusy === "apply" ? <RefreshCw size={11} className="spin-icon" /> : <Play size={11} />} APPLY {latestRun && (latestRun.autonomyLevel !== "AUTONOMOUS" || latestRun.stagedPatches.some((patch) => patch.operation === "delete")) && !latestRun.humanApprovedAt ? "· LOCKED" : ""}
                  </button>
                </div>
                {executionError ? <p className="github-error">{executionError}</p> : null}
                {fileView ? (
                  <div className="file-view">
                    <div className="file-view-head"><span>{fileView.filePath} · {fileView.lines} lines</span><button className="console-link" type="button" onClick={() => setFileView(null)}>close</button></div>
                    <pre>{fileView.content.slice(0, 12_000)}</pre>
                  </div>
                ) : null}
              </div>
              <div className="diff-panel">
                <span className="card-label">{previews.length ? "DRAFT DIFF PREVIEW" : "STAGED DIFF PREVIEW"}</span>
                {previews.length && currentReview ? <button className="console-link" type="button" onClick={() => setPreviews([])}>VIEW STAGED DIFF</button> : null}
                {reviewRunId && reviewError && !previews.length ? <p className="github-error">{reviewError}</p> : null}
                {visiblePreviews.map((preview) => (
                  <div key={preview.filePath} className={`diff-file ${preview.ok ? "" : "rejected"}`}>
                    <div className="diff-file-head">
                      <span><FileCode2 size={10} /> {preview.filePath} <em>{preview.operation}</em></span>
                      <span>{preview.ok ? <><span className="green">+{preview.addedLines}</span> <span className="red">−{preview.removedLines}</span></> : <span className="red">{preview.error}</span>}</span>
                    </div>
                    <p className="diff-rationale">{preview.rationale}</p>
                    {preview.diff.length ? (
                      <pre className="diff-body">{preview.diff.map((line, index) => <span key={index} className={`diff-line ${line.type}`}>{line.type === "added" ? "+" : line.type === "removed" ? "−" : " "} {line.text}{"\n"}</span>)}</pre>
                    ) : null}
                  </div>
                ))}
                {!visiblePreviews.length && !reviewRunId ? <div className="empty-state"><div><strong>No staged patches</strong>Read a file, compose a search/replace patch with a rationale, queue it, then stage to see the validated diff.</div></div> : null}
              </div>
            </div>
          </section>
        </div>

        <footer className="footer-strip">
          <div className="footer-left">
            <span className="footer-tag"><span className={`status-dot ${overview ? "online" : apiError ? "error" : ""}`} />{overview ? "CORE OPERATIONAL" : "CONNECTING TO CORE"}</span>
            <i className="footer-divider" />
            <span className="footer-tag"><Database size={10} />POSTGRESQL / DRIZZLE</span>
            <i className="footer-divider" />
            <span className="footer-tag"><Braces size={10} />TREE-SITTER WASM</span>
          </div>
          <div className="footer-right">
            <span>{repo?.scanningMs ?? 0} MS INDEX</span>
            <i className="footer-divider" />
            <span>{overview?.metrics.totalRuns ?? 0} PERSISTED RUNS</span>
            <i className="footer-divider" />
            <span>{overview?.metrics.filesModified ?? 0} FILES MODIFIED · {overview?.metrics.activeSnapshots ?? 0} ROLLBACK SNAPSHOTS · {overview?.metrics.deliveredRuns ?? 0} DELIVERED</span>
          </div>
        </footer>
      </main>
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </div>
  );
}
