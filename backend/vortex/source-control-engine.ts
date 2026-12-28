import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@backend/db";
import { auditEvents } from "@backend/db/schema";
import { auditSnapshotIntegrity, readSnapshotManifest, resolveSafeWorkspacePath } from "./execution-engine";
import { currentRunEvidence, latestEvidence } from "./quality-engine";
import type { EngineeringRunRecord } from "./types";
import { WORKSPACE_ROOT } from "../workspace-root";

const execFileAsync = promisify(execFile);
const REQUIRED_PUBLISH_EVIDENCE = [
  "typecheck", "lint", "unit-tests", "production-build", "user-journeys",
  "security-scan", "api-db-integration", "deployment-health", "diff-review", "documentation",
];

function gitEnvironment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV ?? "development",
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? process.env.USERPROFILE ?? "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
  };
}

async function git(args: string[], timeout = 15_000) {
  const { stdout, stderr } = await execFileAsync("git", ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd: WORKSPACE_ROOT,
    timeout,
    maxBuffer: 1_000_000,
    windowsHide: true,
    env: gitEnvironment(),
  });
  return { stdout: stdout.toString(), stderr: stderr.toString() };
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function trackedFileAtHead(filePath: string) {
  try {
    return (await git(["show", `HEAD:./${filePath}`])).stdout;
  } catch {
    return null;
  }
}

async function headFileMode(filePath: string) {
  const result = await git(["ls-tree", "-z", "HEAD", "--", filePath]);
  const entry = result.stdout.split("\0").find(Boolean);
  if (!entry) return null;
  const descriptor = entry.split("\t", 1)[0];
  const [mode, type] = descriptor.split(" ");
  return type === "blob" && (mode === "100644" || mode === "100755") ? mode : null;
}

async function assertSnapshotStartsAtHead(run: EngineeringRunRecord, files: string[]) {
  const snapshotId = run.snapshotId;
  if (!snapshotId) throw new Error("The run has no rollback snapshot.");
  const manifest = await readSnapshotManifest(snapshotId);
  const entries = new Map(manifest.files.map((file) => [file.filePath, file]));
  for (const filePath of files) {
    const entry = entries.get(filePath);
    if (!entry) throw new Error(`The snapshot does not contain ${filePath}.`);
    const atHead = await trackedFileAtHead(filePath);
    if (entry.operation === "create") {
      if (atHead !== null) throw new Error(`Refusing to commit ${filePath}: it existed in Git before this run created it.`);
    } else if (atHead === null || !entry.beforeHash || sha256(atHead) !== entry.beforeHash) {
      throw new Error(`Refusing to commit ${filePath}: its pre-run contents do not match HEAD.`);
    }
  }
}

export async function assertPublishableRun(run: EngineeringRunRecord) {
  if (run.status !== "verification_recorded" && run.status !== "delivered") throw new Error("Publication requires a run whose latest verification passed.");
  if (run.clarificationRequest || run.blockers.length > 0) throw new Error("Open clarifications or documented blockers prevent publication.");
  const snapshotId = run.snapshotId;
  if (!snapshotId || run.modifiedFiles.length === 0) throw new Error("Publication requires an applied patch snapshot and changed files.");
  const evidence = currentRunEvidence(run);
  const missing = REQUIRED_PUBLISH_EVIDENCE.filter((kind) => latestEvidence(evidence, kind)?.exitCode !== 0);
  if (missing.length > 0) throw new Error(`Publication requires passing evidence for: ${missing.join(", " )}.`);
  const manifest = await readSnapshotManifest(snapshotId);
  if (manifest.files.some((file) => !file.afterHash || (file.operation !== "create" && !file.beforeHash))) {
    throw new Error("Publication requires a snapshot with complete file integrity hashes.");
  }
  const integrity = await auditSnapshotIntegrity(snapshotId);
  if (!integrity.ok) throw new Error(`The verified workspace changed after verification: ${[...integrity.missingFiles, ...integrity.changedFiles].join(", ")}.`);
}

export async function requireVerifiedCommitForBranch(run: EngineeringRunRecord, branchName: string) {
  await assertPublishableRun(run);
  const branch = validateBranchName(branchName);
  const events = await db
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(and(eq(auditEvents.runId, run.id), eq(auditEvents.category, "source-control.committed")))
    .orderBy(desc(auditEvents.createdAt))
    .limit(20);
  const recorded = events.map((event) => event.payload).find((payload) =>
    payload.branch === branch && typeof payload.commit === "string" && /^[a-f0-9]{40,64}$/i.test(payload.commit),
  );
  if (!recorded || typeof recorded.commit !== "string") {
    throw new Error(`No audited, verified commit for this run exists on branch ${branch}.`);
  }

  const [currentBranch, currentCommit] = await Promise.all([
    git(["rev-parse", "--abbrev-ref", "HEAD"]),
    git(["rev-parse", "HEAD"]),
  ]);
  if (currentBranch.stdout.trim() !== branch || currentCommit.stdout.trim() !== recorded.commit) {
    throw new Error("The local checkout no longer points to this run's audited verified branch and commit.");
  }
  return { branch, commit: recorded.commit };
}

export function validateBranchName(value: string) {
  const branch = value.trim();
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(branch) ||
    branch.includes("..") || branch.includes("//") || branch.endsWith("/") || branch.endsWith(".") || branch.includes("@{")
  ) {
    throw new Error("Branch name must be a valid, simple Git branch name.");
  }
  return branch;
}

export async function createBranchAndCommitRun(run: EngineeringRunRecord, branchName: string, message: string) {
  await assertPublishableRun(run);
  const snapshotId = run.snapshotId;
  if (!snapshotId) throw new Error("Publication requires an applied patch snapshot.");
  const branch = validateBranchName(branchName);
  const commitMessage = message.trim();
  if (commitMessage.length < 8 || commitMessage.length > 180 || /[\r\n\0]/.test(commitMessage)) {
    throw new Error("Commit message must be a single line from 8 to 180 characters.");
  }
  const files = [...new Set(run.modifiedFiles.map((file) => resolveSafeWorkspacePath(file).relativePath))];
  const repository = await git(["rev-parse", "--is-inside-work-tree"]);
  if (repository.stdout.trim() !== "true") throw new Error("The workspace is not a Git repository.");
  await git(["rev-parse", "--verify", "HEAD"]);

  const status = await git(["status", "--porcelain=v1", "--untracked-files=all", "-z"]);
  const statusEntries = status.stdout.split("\0").filter(Boolean);
  const unrelated = statusEntries.flatMap((entry) => {
    const filePath = entry.slice(3);
    return files.includes(filePath) ? [] : [filePath];
  });
  if (unrelated.length > 0) throw new Error(`The worktree has unrelated changes; refusing to include them: ${unrelated.slice(0, 10).join(", ")}.`);

  const staged = await git(["diff", "--cached", "--name-only", "-z"]);
  if (staged.stdout.length > 0) throw new Error("The Git index already contains staged changes; commit them separately before publishing this run.");
  await assertSnapshotStartsAtHead(run, files);
  const [configuredName, configuredEmail] = await Promise.all([
    git(["config", "user.name"]),
    git(["config", "user.email"]),
  ]);
  if (!configuredName.stdout.trim() || !configuredEmail.stdout.trim()) {
    throw new Error("Configure Git user.name and user.email in this repository before committing.");
  }

  const [originalHead, originalBranch] = await Promise.all([
    git(["rev-parse", "HEAD"]),
    git(["rev-parse", "--abbrev-ref", "HEAD"]),
  ]);
  let branchCreated = false;
  let committed = false;
  try {
    await git(["switch", "-c", branch]);
    branchCreated = true;
    const manifest = await readSnapshotManifest(snapshotId);
    const entries = new Map(manifest.files.map((file) => [file.filePath, file]));
    for (const filePath of files) {
      const entry = entries.get(filePath);
      if (!entry) throw new Error(`The snapshot does not contain ${filePath}.`);
      if (entry.operation === "delete") {
        const exists = await fs.lstat(resolveSafeWorkspacePath(filePath).absolutePath)
          .then(() => true)
          .catch((error: unknown) => {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
            throw error;
          });
        if (exists) throw new Error(`Refusing to commit ${filePath}: it reappeared after verification.`);
        await git(["update-index", "--force-remove", "--", filePath]);
        continue;
      }

      // Avoid `git add`: repository-defined clean filters can execute arbitrary host commands.
      const currentContent = await fs.readFile(resolveSafeWorkspacePath(filePath).absolutePath, "utf8");
      if (!entry.afterHash || sha256(currentContent) !== entry.afterHash) {
        throw new Error(`Refusing to commit ${filePath}: its contents changed after verification.`);
      }
      const blob = (await git(["hash-object", "-w", "--no-filters", "--", filePath])).stdout.trim();
      const stagedContent = (await git(["cat-file", "blob", blob])).stdout;
      if (sha256(stagedContent) !== entry.afterHash) {
        throw new Error(`Refusing to commit ${filePath}: the Git object does not match verified content.`);
      }
      const existingMode = entry.operation === "modify" ? await headFileMode(filePath) : null;
      const mode = existingMode ?? "100644";
      await git(["update-index", "--add", "--cacheinfo", `${mode},${blob},${filePath}`]);
    }

    const staged = await git(["diff", "--cached", "--name-only", "-z"]);
    const stagedFiles = staged.stdout.split("\0").filter(Boolean).sort();
    const expectedFiles = [...files].sort();
    if (stagedFiles.length !== expectedFiles.length || stagedFiles.some((filePath, index) => filePath !== expectedFiles[index])) {
      throw new Error("The staged Git index does not exactly match this verified run.");
    }
    await git(["diff", "--cached", "--check"]);
    await git([
      "-c", "commit.gpgsign=false",
      "-c", `user.name=${configuredName.stdout.trim()}`,
      "-c", `user.email=${configuredEmail.stdout.trim()}`,
      "commit", "-m", commitMessage,
    ], 30_000);
    committed = true;
    const commit = await git(["rev-parse", "HEAD"]);
    return { branch, commit: commit.stdout.trim(), files };
  } catch (error) {
    if (branchCreated && !committed) {
      // The index was empty before this operation. Clear only this run's staged paths and
      // restore the original checkout if the commit failed partway through.
      await git(["reset", "-q", "HEAD", "--", ...files]).catch(() => undefined);
      const currentBranch = await git(["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => null);
      if (currentBranch?.stdout.trim() === branch) {
        const restore = originalBranch.stdout.trim() === "HEAD"
          ? ["switch", "--detach", originalHead.stdout.trim()]
          : ["switch", originalBranch.stdout.trim()];
        await git(restore).catch(() => undefined);
      }
      const branchHead = await git(["rev-parse", `refs/heads/${branch}`]).catch(() => null);
      if (branchHead?.stdout.trim() === originalHead.stdout.trim()) {
        await git(["branch", "-D", "--", branch]).catch(() => undefined);
      }
    }
    throw error;
  }
}
