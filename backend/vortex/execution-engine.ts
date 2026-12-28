import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { WORKSPACE_ROOT } from "../workspace-root";

// Paths are validated by resolveSafeWorkspacePath before any call below. The indirection stops
// Turbopack from tracing the entire project as a static asset because of dynamic file access.
const fs = fsPromises;
const writeFile = (file: string, data: string, options: "utf8" | { encoding: "utf8"; mode?: number }): Promise<void> => fs.writeFile(/*turbopackIgnore: true*/ file, data, options);
const lstat = (file: string) => fs.lstat(/*turbopackIgnore: true*/ file, { bigint: true });
const realpath = (file: string) => fs.realpath(/*turbopackIgnore: true*/ file);
const open = (file: string) => fs.open(/*turbopackIgnore: true*/ file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
const mkdir = (directory: string, options: { recursive: true }) => fs.mkdir(/*turbopackIgnore: true*/ directory, options);
const rename = (source: string, destination: string) => fs.rename(/*turbopackIgnore: true*/ source, destination);
const link = (source: string, destination: string) => fs.link(/*turbopackIgnore: true*/ source, destination);
const unlink = (file: string) => fs.unlink(/*turbopackIgnore: true*/ file);
const rm = (target: string, options: { recursive: true; force: true }) => fs.rm(/*turbopackIgnore: true*/ target, options);

/* ------------------------------------------------------------------ */
/* Workspace boundary                                                  */
/* ------------------------------------------------------------------ */

export const PROTECTED_NAMES = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.example",
  "id_rsa",
  "id_ed25519",
  "package-lock.json",
  "constitution.ts",
  "contracts.ts",
  "autonomy-gate.ts",
  "execution-engine.ts",
  "security.ts",
  "api-auth.ts",
  "audit-engine.ts",
  "legacy-execution.ts",
  "memory-engine.ts",
  "model-provider.ts",
  "patch-proposal-engine.ts",
  "patch-workflow.ts",
  "quality-engine.ts",
  "run-revision.ts",
  "tool-runtime.ts",
  "verification-engine.ts",
  "web-research.ts",
  "source-control-engine.ts",
  "github-publisher.ts",
  "mcp-discovery.ts",
  "mcp-registry.ts",
  "dockerfile.sandbox",
  "vortex-sandbox-entrypoint.sh",
]);

const PROTECTED_DIRECTORIES = new Set([
  ".git", ".vortex", "node_modules", ".next", ".aws", ".ssh", ".codex", ".kube", ".gnupg", ".docker", "skills", "prompts",
]);
const CONTROL_ROUTES = [
  "aegis/approve", "aegis/clarify", "aegis/delegate", "aegis/deliver", "aegis/events", "aegis/report",
  "artifacts", "artifacts/[id]", "chat/stream", "console", "execute-code", "execute-code/stream",
  "execution/apply", "execution/file", "execution/propose", "execution/rollback", "execution/stage", "execution/terminal",
  "mcp", "mcp/discovery", "mcp/registry", "operator/session", "overview", "project",
  "publish/deploy", "publish/release", "source-control/commit", "tools/github-search", "tools/web-research", "verification",
];
const PROTECTED_PATHS = new Set(CONTROL_ROUTES.flatMap((route) => [
  `backend/http/v1/${route}/route.ts`,
  `frontend/src/app/api/v1/${route}/route.ts`,
]));

function isProtectedName(name: string) {
  const normalized = name.toLowerCase();
  return PROTECTED_NAMES.has(normalized) ||
    normalized.startsWith(".env.") ||
    /^id_(?:rsa|ed25519)(?:$|\.)/.test(normalized) ||
    /\.(?:pem|key|p12|pfx)$/i.test(normalized) ||
    ["credentials", "credentials.json", "secrets.env"].includes(normalized);
}
const WRITABLE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".mdx", ".css",
  ".scss", ".html", ".yml", ".yaml", ".toml", ".txt", ".sql", ".py", ".go", ".rs", ".sh",
]);
const MAX_FILE_BYTES = 500_000;
const MAX_PATCHES_PER_BATCH = 20;
const MAX_BLOCK_LENGTH = 60_000;
const MAX_PATCH_RESULT_BYTES = MAX_FILE_BYTES + MAX_BLOCK_LENGTH * 3;
const SINGLE_LINK = BigInt(1);

export type FilePatch = {
  filePath: string;
  operation: "modify" | "create" | "delete";
  searchBlock?: string;
  replaceBlock: string;
  rationale: string;
};

export type DiffLine = { type: "context" | "removed" | "added"; text: string };

export type PatchPreview = {
  filePath: string;
  operation: FilePatch["operation"];
  rationale: string;
  ok: boolean;
  error: string | null;
  originalBytes: number;
  resultBytes: number;
  removedLines: number;
  addedLines: number;
  diff: DiffLine[];
};

export type SnapshotManifest = {
  id: string;
  runId: string | null;
  createdAt: string;
  rolledBackAt: string | null;
  files: Array<{
    filePath: string;
    operation: FilePatch["operation"];
    backupName: string | null;
    bytesBefore: number;
    bytesAfter: number;
    beforeHash?: string;
    afterHash?: string;
  }>;
};

export type ApplyResult = {
  snapshotId: string;
  modifiedFiles: string[];
  previews: PatchPreview[];
  durationMs: number;
};

export type PatchBase = { filePath: string; hash: string | null; mode: number | null };

export class ExecutionBoundaryError extends Error {}

export function resolveSafeWorkspacePath(relativePath: string, root = WORKSPACE_ROOT) {
  const normalized = relativePath.replace(/\\/g, "/").trim();
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.includes("\0")) {
    throw new ExecutionBoundaryError("Only relative workspace paths are allowed.");
  }
  const segments = normalized.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) {
    throw new ExecutionBoundaryError("Path traversal is not allowed.");
  }
  if (segments.some((segment) => PROTECTED_DIRECTORIES.has(segment.toLowerCase()))) {
    throw new ExecutionBoundaryError("The requested path is inside a protected directory.");
  }
  const configuredSkillsDirectory = (process.env.VORTEX_SKILLS_DIR?.trim() || "skills").replace(/\\/g, "/");
  const configuredSkillsSegments = configuredSkillsDirectory.split("/").map((segment) => segment.toLowerCase());
  if (!configuredSkillsDirectory.startsWith("/") && !/^[A-Za-z]:/.test(configuredSkillsDirectory)
    && configuredSkillsSegments.every((segment) => segment && segment !== "." && segment !== ".." && !segment.includes("\0"))
    && segments.length >= configuredSkillsSegments.length
    && configuredSkillsSegments.every((segment, index) => segment === segments[index]?.toLowerCase())) {
    throw new ExecutionBoundaryError("The requested path is inside the configured protected skills directory.");
  }
  if (segments.some(isProtectedName)) {
    throw new ExecutionBoundaryError("The requested file is protected from VORTEX mutation.");
  }
  if (PROTECTED_PATHS.has(segments.join("/").toLowerCase())) {
    throw new ExecutionBoundaryError("The requested system control route is protected from VORTEX mutation.");
  }
  const absoluteRoot = path.resolve(/*turbopackIgnore: true*/ root);
  const absolutePath = path.resolve(absoluteRoot, segments.join("/"));
  const fromRoot = path.relative(absoluteRoot, absolutePath);
  if (fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    throw new ExecutionBoundaryError("The requested path escapes the project root.");
  }
  return { absolutePath, relativePath: segments.join("/") };
}

/** Resolve a workspace path while refusing symlinked ancestors and leaves. */
async function resolveNonSymlinkPath(relativePath: string, root: string, allowMissing: boolean, snapshot = false) {
  const canonicalRoot = await realpath(root).catch(() => {
    throw new ExecutionBoundaryError("The workspace root is not available.");
  });
  const segments = relativePath.replace(/\\/g, "/").split("/").filter(Boolean);
  let current = canonicalRoot;
  let info: BigIntStats | null = null;

  function checkCanonicalPath(absolutePath: string) {
    const fromRoot = path.relative(canonicalRoot, absolutePath);
    if (fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
      throw new ExecutionBoundaryError("The requested path escapes the project root.");
    }
    if (!snapshot) resolveSafeWorkspacePath(fromRoot, canonicalRoot);
  }

  for (const [index, segment] of segments.entries()) {
    const candidate = path.join(current, segment);
    try {
      info = await lstat(candidate);
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") {
        const absolutePath = path.join(current, ...segments.slice(index));
        checkCanonicalPath(absolutePath);
        return { absolutePath, info: null };
      }
      throw new ExecutionBoundaryError("The requested path does not exist inside the workspace.");
    }
    if (info.isSymbolicLink()) {
      throw new ExecutionBoundaryError("Symbolic links are not allowed inside the workspace boundary.");
    }
    if (index < segments.length - 1 && !info.isDirectory()) {
      throw new ExecutionBoundaryError("A parent path is not a directory.");
    }
    current = await realpath(candidate);
    checkCanonicalPath(current);
    if (!sameFile(info, await lstat(current))) {
      throw new ExecutionBoundaryError("The requested path changed while resolving it.");
    }
  }

  return { absolutePath: current, info };
}

function sameFile(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino;
}

function assertReadableFile(info: BigIntStats, maxBytes: number) {
  if (!info.isFile()) throw new ExecutionBoundaryError("The requested path is not a regular file.");
  if (info.nlink !== SINGLE_LINK) throw new ExecutionBoundaryError("Hard-linked files cannot be used by VORTEX.");
  if (info.size > BigInt(maxBytes)) throw new ExecutionBoundaryError(`File exceeds the ${maxBytes}-byte limit.`);
}

/** Read an already jailed path through the verified file descriptor. */
export async function readCheckedText(absolutePath: string, expected: BigIntStats, maxBytes = MAX_FILE_BYTES) {
  assertReadableFile(expected, maxBytes);
  const handle = await open(absolutePath);
  try {
    const before = await handle.stat({ bigint: true });
    assertReadableFile(before, maxBytes);
    if (!sameFile(before, expected)) throw new ExecutionBoundaryError("The requested file changed while opening it.");

    const buffer = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }

    const after = await handle.stat({ bigint: true });
    assertReadableFile(after, maxBytes);
    const current = await lstat(absolutePath);
    if (!current.isFile() || current.nlink !== SINGLE_LINK || !sameFile(current, before) || length !== Number(before.size) ||
        current.ctimeNs !== before.ctimeNs || after.ctimeNs !== before.ctimeNs || after.mtimeNs !== before.mtimeNs) {
      throw new ExecutionBoundaryError("The requested file changed while reading it.");
    }
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
    } catch {
      throw new ExecutionBoundaryError("The requested file is not valid UTF-8 text.");
    }
    return { content, info: after };
  } finally {
    await handle.close();
  }
}

function contentHash(content: string) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Replace one file atomically so a process interruption cannot leave a truncated source file. */
async function atomicWrite(filePath: string, content: string, mode?: number, exclusive = false) {
  const temporaryPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", mode: mode === undefined ? 0o666 : mode & 0o777 });
    if (exclusive) {
      await link(temporaryPath, filePath);
    } else {
      await rename(temporaryPath, filePath);
    }
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
}

function snapshotPath(snapshotId: string, root: string, child = "") {
  if (!/^[a-f0-9-]{36}$/.test(snapshotId)) throw new ExecutionBoundaryError("Invalid snapshot identifier.");
  const relative = path.posix.join(".vortex", "snapshots", snapshotId, child);
  const absolute = path.resolve(root, ...relative.split("/"));
  const fromRoot = path.relative(path.resolve(root), absolute);
  if (fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    throw new ExecutionBoundaryError("Snapshot path escapes the workspace.");
  }
  return { relative, absolute };
}

async function resolveSnapshotFile(snapshotId: string, root: string, child: string, allowMissing: boolean) {
  const target = snapshotPath(snapshotId, root, child);
  return resolveNonSymlinkPath(target.relative, root, allowMissing, true);
}

function validateManifest(value: unknown, snapshotId: string, root: string): SnapshotManifest {
  if (!value || typeof value !== "object") throw new ExecutionBoundaryError("Snapshot manifest is invalid.");
  const manifest = value as Partial<SnapshotManifest>;
  if (
    manifest.id !== snapshotId ||
    typeof manifest.createdAt !== "string" ||
    !(manifest.rolledBackAt === null || typeof manifest.rolledBackAt === "string") ||
    !(manifest.runId === null || typeof manifest.runId === "string") ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > MAX_PATCHES_PER_BATCH
  ) {
    throw new ExecutionBoundaryError("Snapshot manifest is invalid.");
  }

  const seen = new Set<string>();
  for (const file of manifest.files) {
    if (
      !file ||
      typeof file.filePath !== "string" ||
      (file.operation !== "modify" && file.operation !== "create" && file.operation !== "delete") ||
      !Number.isSafeInteger(file.bytesBefore) ||
      !Number.isSafeInteger(file.bytesAfter) ||
      file.bytesBefore < 0 ||
      file.bytesAfter < 0 ||
      (file.backupName !== null && (typeof file.backupName !== "string" || !/^\d+\.bak$/.test(file.backupName))) ||
      ((file.operation === "modify" || file.operation === "delete") && file.backupName === null) ||
      (file.operation === "create" && file.backupName !== null) ||
      (file.beforeHash !== undefined && !/^[a-f0-9]{64}$/.test(file.beforeHash)) ||
      (file.afterHash !== undefined && !/^[a-f0-9]{64}$/.test(file.afterHash))
    ) {
      throw new ExecutionBoundaryError("Snapshot manifest contains an invalid file entry.");
    }
    const safeFile = resolveSafeWorkspacePath(file.filePath, root);
    if (seen.has(safeFile.relativePath)) throw new ExecutionBoundaryError("Snapshot manifest contains duplicate file paths.");
    seen.add(safeFile.relativePath);
  }

  return manifest as SnapshotManifest;
}

function assertWritableTarget(relativePath: string) {
  const extension = path.extname(relativePath).toLowerCase();
  if (!WRITABLE_EXTENSIONS.has(extension)) {
    throw new ExecutionBoundaryError(`Files with the "${extension || "(none)"}" extension cannot be written by VORTEX.`);
  }
}

/* ------------------------------------------------------------------ */
/* Safe reads                                                          */
/* ------------------------------------------------------------------ */

export async function readWorkspaceFile(relativePath: string, root = WORKSPACE_ROOT) {
  const target = resolveSafeWorkspacePath(relativePath, root);
  const safeTarget = await resolveNonSymlinkPath(target.relativePath, root, false);
  const info = safeTarget.info;
  if (!info || !info.isFile()) throw new ExecutionBoundaryError("File not found inside the workspace.");
  const { content, info: checked } = await readCheckedText(safeTarget.absolutePath, info);
  return { filePath: target.relativePath, bytes: Number(checked.size), lines: content.split(/\r?\n/).length, content };
}

/* ------------------------------------------------------------------ */
/* Diffing                                                             */
/* ------------------------------------------------------------------ */

function lcsDiff(before: string[], after: string[]): DiffLine[] {
  // Bounded LCS line diff; falls back to a replace block for very large inputs.
  if (before.length * after.length > 4_000_000) {
    return [
      ...before.map((text) => ({ type: "removed" as const, text })),
      ...after.map((text) => ({ type: "added" as const, text })),
    ];
  }
  const table: Uint32Array[] = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const output: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      output.push({ type: "context", text: before[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      output.push({ type: "removed", text: before[i] });
      i += 1;
    } else {
      output.push({ type: "added", text: after[j] });
      j += 1;
    }
  }
  while (i < before.length) output.push({ type: "removed", text: before[i++] });
  while (j < after.length) output.push({ type: "added", text: after[j++] });
  return output;
}

function trimContext(diff: DiffLine[], context = 3): DiffLine[] {
  const keep = new Array<boolean>(diff.length).fill(false);
  diff.forEach((line, index) => {
    if (line.type === "context") return;
    for (let k = Math.max(0, index - context); k <= Math.min(diff.length - 1, index + context); k += 1) keep[k] = true;
  });
  return diff.filter((_, index) => keep[index]).slice(0, 400);
}

/* ------------------------------------------------------------------ */
/* Preview / staging                                                   */
/* ------------------------------------------------------------------ */

function validatePatchShape(patch: FilePatch) {
  if (!patch.rationale || patch.rationale.trim().length < 8) {
    throw new ExecutionBoundaryError("Every patch requires a rationale of at least 8 characters.");
  }
  if (patch.replaceBlock.length > MAX_BLOCK_LENGTH || (patch.searchBlock ?? "").length > MAX_BLOCK_LENGTH) {
    throw new ExecutionBoundaryError("Patch blocks exceed the 60,000 character limit.");
  }
  if (patch.operation === "modify" && !patch.searchBlock) {
    throw new ExecutionBoundaryError("A modify patch requires a non-empty searchBlock.");
  }
  if (patch.operation === "delete" && patch.searchBlock) {
    throw new ExecutionBoundaryError("A delete patch cannot include a searchBlock.");
  }
}

async function computePatch(patch: FilePatch, root: string) {
  validatePatchShape(patch);
  const target = resolveSafeWorkspacePath(patch.filePath, root);
  assertWritableTarget(target.relativePath);
  const safeTarget = await resolveNonSymlinkPath(target.relativePath, root, patch.operation === "create");
  const existing = safeTarget.info;
  const identity = existing ? `${existing.dev}:${existing.ino}` : safeTarget.absolutePath.toLowerCase();

  if (patch.operation === "create") {
    if (existing) throw new ExecutionBoundaryError("Cannot create a file that already exists; use a modify patch.");
    return { target: { ...target, absolutePath: safeTarget.absolutePath }, identity, before: "", after: patch.replaceBlock, mode: undefined as number | undefined };
  }

  if (!existing || !existing.isFile()) throw new ExecutionBoundaryError("Cannot modify a file that does not exist.");
  const { content: before, info } = await readCheckedText(safeTarget.absolutePath, existing);
  const mode = Number(info.mode);
  if (patch.operation === "delete") {
    return { target: { ...target, absolutePath: safeTarget.absolutePath }, identity, before, after: "", mode };
  }
  const searchBlock = patch.searchBlock as string;
  const firstIndex = before.indexOf(searchBlock);
  if (firstIndex === -1) throw new ExecutionBoundaryError("searchBlock was not found in the target file.");
  if (before.indexOf(searchBlock, firstIndex + searchBlock.length) !== -1) {
    throw new ExecutionBoundaryError("searchBlock matches more than once; provide a unique block.");
  }
  const after = before.slice(0, firstIndex) + patch.replaceBlock + before.slice(firstIndex + searchBlock.length);
  return { target: { ...target, absolutePath: safeTarget.absolutePath }, identity, before, after, mode };
}

function patchBase(patch: FilePatch, change: Awaited<ReturnType<typeof computePatch>>): PatchBase {
  return {
    filePath: change.target.relativePath,
    hash: patch.operation === "create" ? null : contentHash(change.before),
    mode: change.mode === undefined ? null : change.mode & 0o777,
  };
}

export function matchesPatchBase(actual: PatchBase, expected: PatchBase | undefined) {
  return actual.filePath === expected?.filePath && actual.hash === expected.hash && actual.mode === expected.mode;
}

export async function inspectPatchBatch(patches: FilePatch[], root = WORKSPACE_ROOT) {
  if (patches.length === 0) throw new ExecutionBoundaryError("At least one patch is required.");
  if (patches.length > MAX_PATCHES_PER_BATCH) throw new ExecutionBoundaryError(`At most ${MAX_PATCHES_PER_BATCH} patches per batch.`);
  const seen = new Set<string>();
  const previews: PatchPreview[] = [];
  const bases: PatchBase[] = [];

  for (const patch of patches) {
    try {
      const change = await computePatch(patch, root);
      const { target, before, after } = change;
      if (seen.has(change.identity)) {
        throw new ExecutionBoundaryError("A batch may contain only one patch per file.");
      }
      seen.add(change.identity);
      const diff = lcsDiff(before === "" ? [] : before.split("\n"), after.split("\n"));
      previews.push({
        filePath: target.relativePath,
        operation: patch.operation,
        rationale: patch.rationale,
        ok: true,
        error: null,
        originalBytes: Buffer.byteLength(before),
        resultBytes: Buffer.byteLength(after),
        removedLines: diff.filter((line) => line.type === "removed").length,
        addedLines: diff.filter((line) => line.type === "added").length,
        diff: trimContext(diff),
      });
      bases.push(patchBase(patch, change));
    } catch (error) {
      previews.push({
        filePath: patch.filePath,
        operation: patch.operation,
        rationale: patch.rationale,
        ok: false,
        error: error instanceof Error ? error.message : "Patch could not be evaluated.",
        originalBytes: 0,
        resultBytes: 0,
        removedLines: 0,
        addedLines: 0,
        diff: [],
      });
    }
  }
  return { previews, bases };
}

export async function previewPatches(patches: FilePatch[], root = WORKSPACE_ROOT): Promise<PatchPreview[]> {
  return (await inspectPatchBatch(patches, root)).previews;
}

/* ------------------------------------------------------------------ */
/* Apply with snapshot                                                 */
/* ------------------------------------------------------------------ */

async function writeManifest(root: string, manifest: SnapshotManifest) {
  const directoryTarget = await resolveSnapshotFile(manifest.id, root, "", true);
  const directory = directoryTarget.absolutePath;
  await mkdir(directory, { recursive: true });
  const manifestTarget = await resolveSnapshotFile(manifest.id, root, "manifest.json", true);
  await atomicWrite(manifestTarget.absolutePath, JSON.stringify(manifest, null, 2));
}

export async function readSnapshotManifest(snapshotId: string, root = WORKSPACE_ROOT): Promise<SnapshotManifest> {
  const manifestTarget = await resolveSnapshotFile(snapshotId, root, "manifest.json", false).catch((error) => {
    if (error instanceof ExecutionBoundaryError && error.message.includes("does not exist")) return null;
    throw error;
  });
  const raw = manifestTarget?.info ? (await readCheckedText(manifestTarget.absolutePath, manifestTarget.info)).content : null;
  if (!raw) throw new ExecutionBoundaryError("Snapshot not found.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ExecutionBoundaryError("Snapshot manifest is invalid JSON.");
  }
  return validateManifest(parsed, snapshotId, root);
}

export async function applyPatches(
  patches: FilePatch[],
  options: { root?: string; runId?: string | null; expectedBases?: PatchBase[] } = {},
): Promise<ApplyResult> {
  const startedAt = Date.now();
  const root = options.root ?? WORKSPACE_ROOT;
  const previews = await previewPatches(patches, root);
  const failed = previews.filter((preview) => !preview.ok);
  if (failed.length > 0) {
    throw new ExecutionBoundaryError(
      `Batch rejected before any write: ${failed.map((item) => `${item.filePath}: ${item.error}`).join("; ")}`,
    );
  }

  // Re-compute against the current disk state so the snapshot captures exact originals.
  const computed = [];
  for (const patch of patches) computed.push({ patch, ...(await computePatch(patch, root)) });
  if (new Set(computed.map(({ identity }) => identity)).size !== computed.length) {
    throw new ExecutionBoundaryError("A batch may contain only one patch per file.");
  }
  if (options.expectedBases && (computed.length !== options.expectedBases.length || computed.some(
    (entry, index) => !matchesPatchBase(patchBase(entry.patch, entry), options.expectedBases?.[index]),
  ))) {
    throw new ExecutionBoundaryError("The workspace base changed since review. Restage and review the patch batch again.");
  }

  const snapshotId = randomUUID();
  const snapshotDirectory = (await resolveSnapshotFile(snapshotId, root, "", true)).absolutePath;
  await mkdir(snapshotDirectory, { recursive: true });
  const manifest: SnapshotManifest = {
    id: snapshotId,
    runId: options.runId ?? null,
    createdAt: new Date().toISOString(),
    rolledBackAt: null,
    files: [],
  };

  for (const [index, entry] of computed.entries()) {
    let backupName: string | null = null;
    if (entry.patch.operation === "modify" || entry.patch.operation === "delete") {
      backupName = `${index}.bak`;
      const backup = await resolveSnapshotFile(snapshotId, root, backupName, true);
      await atomicWrite(backup.absolutePath, entry.before);
    }
    manifest.files.push({
      filePath: entry.target.relativePath,
      operation: entry.patch.operation,
      backupName,
      bytesBefore: Buffer.byteLength(entry.before),
      bytesAfter: Buffer.byteLength(entry.after),
      beforeHash: entry.patch.operation !== "create" ? contentHash(entry.before) : undefined,
      afterHash: contentHash(entry.after),
    });
  }
  await writeManifest(root, manifest);

  const written: string[] = [];
  try {
    for (const entry of computed) {
      let safeTarget = await resolveNonSymlinkPath(entry.target.relativePath, root, entry.patch.operation === "create");
      if (entry.patch.operation === "create" && !safeTarget.info) {
        await mkdir(path.dirname(safeTarget.absolutePath), { recursive: true });
        safeTarget = await resolveNonSymlinkPath(entry.target.relativePath, root, true);
      }
      if (entry.patch.operation === "create" && safeTarget.info) {
        throw new ExecutionBoundaryError(`File appeared after staging: ${entry.target.relativePath}`);
      }
      if ((entry.patch.operation === "modify" || entry.patch.operation === "delete") && !safeTarget.info?.isFile()) {
        throw new ExecutionBoundaryError(`File changed after staging: ${entry.target.relativePath}`);
      }
      if (entry.patch.operation === "modify" || entry.patch.operation === "delete") {
        const { content, info } = await readCheckedText(safeTarget.absolutePath, safeTarget.info!);
        if (`${info.dev}:${info.ino}` !== entry.identity || contentHash(content) !== contentHash(entry.before) ||
            (Number(info.mode) & 0o777) !== (entry.mode! & 0o777)) {
          throw new ExecutionBoundaryError(`File content changed after staging: ${entry.target.relativePath}`);
        }
      }
      if (entry.patch.operation === "delete") {
        await unlink(safeTarget.absolutePath);
      } else {
        await atomicWrite(safeTarget.absolutePath, entry.after, entry.mode, entry.patch.operation === "create");
      }
      written.push(entry.target.relativePath);
    }
  } catch (error) {
    let recoveryMessage = "";
    try {
      await rollbackSnapshot(snapshotId, root);
      recoveryMessage = "The snapshot rollback completed.";
    } catch (recoveryError) {
      recoveryMessage = `Automatic rollback could not complete: ${recoveryError instanceof Error ? recoveryError.message : "unknown recovery error"}. Keep snapshot ${snapshotId} for recovery.`;
    }
    throw new ExecutionBoundaryError(
      `Write failed after ${written.length} file(s). ${recoveryMessage} ${error instanceof Error ? error.message : ""}`.trim(),
    );
  }

  return { snapshotId, modifiedFiles: written, previews, durationMs: Date.now() - startedAt };
}

/* ------------------------------------------------------------------ */
/* Rollback                                                            */
/* ------------------------------------------------------------------ */

export async function rollbackSnapshot(snapshotId: string, root = WORKSPACE_ROOT) {
  const manifest = await readSnapshotManifest(snapshotId, root);
  if (manifest.rolledBackAt) {
    return { snapshotId, restoredFiles: [] as string[], removedFiles: [] as string[], alreadyRolledBack: true };
  }
  const restoredFiles: string[] = [];
  const removedFiles: string[] = [];

  // Validate the entire batch before the first restore so a later user edit is never overwritten.
  const entries: Array<{
    file: SnapshotManifest["files"][number];
    absolutePath: string;
    backup: string | null;
    mode?: number;
    info: BigIntStats | null;
    action: "restore" | "remove" | "skip";
  }> = [];
  for (const file of manifest.files) {
    const target = resolveSafeWorkspacePath(file.filePath, root);
    const safeTarget = await resolveNonSymlinkPath(target.relativePath, root, true);
    const currentInfo = safeTarget.info;
    const current = currentInfo ? (await readCheckedText(safeTarget.absolutePath, currentInfo, MAX_PATCH_RESULT_BYTES)).content : null;
    const beforeMatches = current !== null && (file.beforeHash
      ? contentHash(current) === file.beforeHash
      : Buffer.byteLength(current) === file.bytesBefore);
    const afterMatches = current !== null && (file.afterHash
      ? contentHash(current) === file.afterHash
      : Buffer.byteLength(current) === file.bytesAfter);
    let action: "restore" | "remove" | "skip";
    if (file.operation === "modify") {
      if (beforeMatches && !afterMatches) action = "skip";
      else if (afterMatches) action = "restore";
      else throw new ExecutionBoundaryError(`Rollback stopped because ${file.filePath} changed after this snapshot was applied.`);
    } else if (file.operation === "delete") {
      if (current === null) action = "restore";
      else if (beforeMatches) action = "skip";
      else throw new ExecutionBoundaryError(`Rollback stopped because ${file.filePath} changed after this snapshot was applied.`);
    } else if (current === null) {
      action = "skip";
    } else if (afterMatches) {
      action = "remove";
    } else {
      throw new ExecutionBoundaryError(`Rollback stopped because ${file.filePath} changed after this snapshot was applied.`);
    }
    let backup: string | null = null;
    if (action === "restore" && (file.operation === "modify" || file.operation === "delete") && file.backupName) {
      const backupPath = await resolveSnapshotFile(snapshotId, root, file.backupName, false);
      if (!backupPath.info) throw new ExecutionBoundaryError(`Rollback snapshot backup for ${file.filePath} is missing.`);
      backup = (await readCheckedText(backupPath.absolutePath, backupPath.info)).content;
      if (file.beforeHash && contentHash(backup) !== file.beforeHash) {
        throw new ExecutionBoundaryError(`Rollback snapshot backup for ${file.filePath} failed its integrity check.`);
      }
    }
    entries.push({ file, absolutePath: safeTarget.absolutePath, backup, mode: currentInfo ? Number(currentInfo.mode) : undefined, info: currentInfo, action });
  }

  for (const { file, absolutePath, backup, mode, info, action } of entries) {
    if (action === "skip") continue;
    const current = await resolveNonSymlinkPath(file.filePath, root, true);
    if (current.absolutePath !== absolutePath || (info
      ? !current.info || !sameFile(current.info, info) || current.info.nlink !== SINGLE_LINK || current.info.ctimeNs !== info.ctimeNs
      : current.info !== null)) {
      throw new ExecutionBoundaryError(`Rollback stopped because ${file.filePath} changed during restore.`);
    }
    if (action === "restore" && (file.operation === "modify" || file.operation === "delete") && backup !== null) {
      await atomicWrite(absolutePath, backup, mode, file.operation === "delete");
      restoredFiles.push(file.filePath);
    } else if (action === "remove" && file.operation === "create") {
      await unlink(absolutePath);
      removedFiles.push(file.filePath);
    }
  }

  manifest.rolledBackAt = new Date().toISOString();
  await writeManifest(root, manifest);
  return { snapshotId, restoredFiles, removedFiles, alreadyRolledBack: false };
}

/** Confirms that every file touched by a snapshot still exists and no file was deleted by the engine. */
export async function auditSnapshotIntegrity(snapshotId: string, root = WORKSPACE_ROOT) {
  const manifest = await readSnapshotManifest(snapshotId, root);
  const missing: string[] = [];
  const changed: string[] = [];
  const deletedFiles: string[] = [];
  for (const file of manifest.files) {
    const target = resolveSafeWorkspacePath(file.filePath, root);
    const safeTarget = await resolveNonSymlinkPath(target.relativePath, root, true);
    const exists = safeTarget.info?.isFile() ?? false;
    if (!exists && !manifest.rolledBackAt && file.operation !== "delete") missing.push(target.relativePath);
    if (!exists && !manifest.rolledBackAt && file.operation === "delete") deletedFiles.push(target.relativePath);
    if (exists && !manifest.rolledBackAt && file.operation === "delete") changed.push(target.relativePath);
    if (exists && !manifest.rolledBackAt && file.afterHash) {
      const { content: current } = await readCheckedText(safeTarget.absolutePath, safeTarget.info!, MAX_PATCH_RESULT_BYTES);
      if (contentHash(current) !== file.afterHash) changed.push(target.relativePath);
    }
  }
  return {
    snapshotId,
    rolledBack: Boolean(manifest.rolledBackAt),
    filesTouched: manifest.files.map((file) => file.filePath),
    deletionsPerformed: deletedFiles.length,
    deletedFiles,
    missingFiles: missing,
    changedFiles: changed,
    ok: missing.length === 0 && changed.length === 0,
  };
}

export async function removeSnapshotDirectory(snapshotId: string, root = WORKSPACE_ROOT) {
  await readSnapshotManifest(snapshotId, root);
  const target = await resolveSnapshotFile(snapshotId, root, "", false);
  await rm(target.absolutePath, { recursive: true, force: true });
}

export const EXECUTION_ADAPTER_STATUS = {
  fileMutation: "enabled-with-snapshot-rollback",
  arbitraryShell: "disabled",
  safeWorkspaceInspection: "enabled",
  allowlistedVerification: "enabled",
  protectedNames: [...PROTECTED_NAMES],
} as const;
