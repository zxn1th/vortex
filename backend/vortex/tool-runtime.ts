import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WORKSPACE_ROOT } from "../workspace-root";

export type SafeAction = "typecheck" | "lint" | "unit-tests" | "production-build" | "browser-tests" | "repo-status";
export type ToolAction = SafeAction | "terminal";

export type ToolResult = {
  action: ToolAction;
  command: string;
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
};

const ACTION_TIMEOUTS: Record<SafeAction, number> = {
  typecheck: 90_000,
  lint: 90_000,
  "unit-tests": 90_000,
  "production-build": 180_000,
  "browser-tests": 180_000,
  "repo-status": 3_000,
};

const EXCLUDED_DIRECTORIES = new Set([
  ".git", ".vortex", ".next", "node_modules", ".aws", ".ssh", ".codex", ".kube", ".gnupg", ".docker",
  ".turbo", ".vercel", ".vscode", ".idea", ".config", ".cache", "coverage", "dist", "out", "build", "test-results", "playwright-report",
]);
const EXCLUDED_FILES = new Set([".npmrc", ".yarnrc", ".netrc", ".git-credentials", "credentials", "credentials.json"]);
const MAX_SANDBOX_FILES = 20_000;
const MAX_SANDBOX_BYTES = 1_000_000_000;

function minimalActionEnvironment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV ?? "development",
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? process.env.USERPROFILE ?? "",
    TMPDIR: process.env.TMPDIR,
    SystemRoot: process.env.SystemRoot,
    CI: "1",
    FORCE_COLOR: "0",
    NEXT_TELEMETRY_DISABLED: "1",
    DATABASE_URL: "postgresql://vortex:offline@127.0.0.1:1/vortex",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  };
}

function excludedPath(relativePath: string) {
  const segments = relativePath.split(path.sep).filter(Boolean);
  return segments.some((segment, index) => {
    const lower = segment.toLowerCase();
    if (EXCLUDED_DIRECTORIES.has(lower)) return true;
    if (index < segments.length - 1 && lower.startsWith(".env")) return true;
    if (EXCLUDED_FILES.has(lower) || lower.startsWith(".env") || /\.(?:pem|key|p12|pfx)$/i.test(lower)) return true;
    if (/(^|[._-])(?:credentials?|secrets?)(?:[._-]|$)/i.test(lower)) return true;
    return /^id_(?:rsa|ed25519)(?:$|\.)/.test(lower);
  });
}

async function createSanitizedWorkspaceCopy() {
  const sourceRoot = WORKSPACE_ROOT;
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "vortex-sandbox-input-"));
  const workspacePath = path.join(temporaryRoot, "workspace");
  let copiedFiles = 0;
  let copiedBytes = 0;

  try {
    await fs.cp(sourceRoot, workspacePath, {
      recursive: true,
      dereference: false,
      filter: async (sourcePath) => {
        const relative = path.relative(sourceRoot, sourcePath);
        if (relative && excludedPath(relative)) return false;
        const info = await fs.lstat(sourcePath).catch(() => null);
        if (!info || info.isSymbolicLink() || (info.isFile() && info.nlink > 1)) return false;
        if (info.isFile()) {
          copiedFiles += 1;
          copiedBytes += info.size;
          if (copiedFiles > MAX_SANDBOX_FILES || copiedBytes > MAX_SANDBOX_BYTES) {
            throw new Error("The sanitized sandbox workspace exceeds its file or size limit.");
          }
        }
        return info.isDirectory() || info.isFile();
      },
    });
    await normalizeSandboxPermissions(workspacePath);
    return { temporaryRoot, workspacePath };
  } catch (error) {
    await fs.rm(temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function normalizeSandboxPermissions(directory: string): Promise<void> {
  await fs.chmod(directory, 0o755);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await normalizeSandboxPermissions(target);
    } else if (entry.isFile()) {
      const info = await fs.lstat(target);
      await fs.chmod(target, info.mode & 0o111 ? 0o755 : 0o644);
    }
  }
}

type SanitizedWorkspaceCopy = Awaited<ReturnType<typeof createSanitizedWorkspaceCopy>>;

function dockerInvocation(action: ToolAction, workspacePath: string) {
  const image = process.env.VORTEX_SANDBOX_IMAGE?.trim();
  if (!image || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,240}$/.test(image)) {
    throw new Error("Docker sandbox is enabled, but VORTEX_SANDBOX_IMAGE is missing or invalid.");
  }
  const args = [
    "run", "--rm", "--pull=never", "--network=none", "--read-only",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=128",
    "--memory=2g", "--cpus=2", "--stop-timeout=3",
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=2g,mode=1777",
    "--volume", `${workspacePath}:/vortex:ro`,
    "--entrypoint", "/usr/local/bin/vortex-sandbox-entrypoint",
    image,
    action,
  ];
  return { executable: "docker", args };
}

function executeAction(action: ToolAction, executable: string, args: string[], timeoutMs: number, startedAt: number): Promise<ToolResult> {
  return new Promise((resolve) => {
    execFile(/*turbopackIgnore: true*/ executable, args, {
      cwd: WORKSPACE_ROOT,
      timeout: timeoutMs,
      maxBuffer: 1_000_000,
      windowsHide: true,
      env: minimalActionEnvironment(),
    }, (error, stdout, stderr) => {
      const commandError = error as (NodeJS.ErrnoException & { code?: number; killed?: boolean }) | null;
      const exitCode = !error ? 0 : typeof commandError?.code === "number" ? commandError.code : 1;
      resolve({
        action,
        command: action === "terminal" ? "docker run <sandbox> terminal <approved command>" : [executable, ...args].join(" "),
        ok: exitCode === 0,
        exitCode,
        stdout: stdout.toString().slice(0, 16_000),
        stderr: stderr.toString().slice(0, 16_000),
        durationMs: Date.now() - startedAt,
        timedOut: Boolean(commandError?.killed),
      });
    });
  });
}

function failure(action: ToolAction, command: string, error: unknown, startedAt: number): ToolResult {
  return {
    action,
    command,
    ok: false,
    exitCode: 2,
    stdout: "",
    stderr: error instanceof Error ? error.message : "The requested action could not start.",
    durationMs: Date.now() - startedAt,
    timedOut: false,
  };
}

export async function runSandboxedCommand(command: string): Promise<ToolResult> {
  const startedAt = Date.now();
  const sandboxMode = process.env.VORTEX_SANDBOX_RUNTIME?.trim().toLowerCase() || "docker";
  if (sandboxMode !== "docker") {
    return failure("terminal", "docker sandbox terminal", new Error("Arbitrary terminal commands require VORTEX_SANDBOX_RUNTIME=docker."), startedAt);
  }
  let workspace: SanitizedWorkspaceCopy | undefined;
  try {
    workspace = await createSanitizedWorkspaceCopy();
    const invocation = dockerInvocation("terminal", workspace.workspacePath);
    invocation.args.push(command);
    return await executeAction("terminal", invocation.executable, invocation.args, 60_000, startedAt);
  } catch (error) {
    return failure("terminal", "docker sandbox terminal", error, startedAt);
  } finally {
    if (workspace) await fs.rm(workspace.temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Executes fixed, allowlisted commands only. No user-supplied shell or arguments are accepted. */
export async function runSafeAction(action: SafeAction): Promise<ToolResult> {
  if (!Object.hasOwn(ACTION_TIMEOUTS, action)) throw new Error("The requested tool action is not allowlisted.");
  const timeoutMs = ACTION_TIMEOUTS[action];

  const startedAt = Date.now();
  const sandboxMode = process.env.VORTEX_SANDBOX_RUNTIME?.trim().toLowerCase() || "docker";
  if (sandboxMode !== "docker") {
    return failure(action, "VORTEX_SANDBOX_RUNTIME", new Error("Workspace verification requires VORTEX_SANDBOX_RUNTIME=docker."), startedAt);
  }

  // Git metadata is intentionally excluded from the mounted sandbox copy, so this fixed,
  // non-mutating status query runs directly on the host with optional Git work disabled.
  if (action === "repo-status") {
    return executeAction(action, "git", [
      "--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "status", "--short", "--branch",
    ], timeoutMs, startedAt);
  }

  let workspace: SanitizedWorkspaceCopy | undefined;
  try {
    workspace = await createSanitizedWorkspaceCopy();
    const invocation = dockerInvocation(action, workspace.workspacePath);
    return await executeAction(action, invocation.executable, invocation.args, timeoutMs, startedAt);
  } catch (error) {
    return failure(action, "docker sandbox action", error, startedAt);
  } finally {
    if (workspace) await fs.rm(workspace.temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
