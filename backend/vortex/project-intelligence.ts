import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Language, Parser } from "web-tree-sitter";
import { wasmURL } from "@2h2d/tree-sitter-wasms";
import { WORKSPACE_ROOT } from "../workspace-root";

const execFileAsync = promisify(execFile);
const ROOT = WORKSPACE_ROOT;
const MAX_FILES = 1_200;
const MAX_AST_FILES = 180;
const MAX_SOURCE_BYTES = 350_000;
const INDEXABLE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs",
  ".html", ".css", ".scss", ".md", ".mdx", ".json", ".yml", ".yaml",
  ".toml", ".sh",
]);
const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs",
]);
const AST_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRECTORIES = new Set([
  ".git", ".next", ".turbo", ".vercel", "node_modules", "dist", "build",
  "coverage", "out", "vendor", "target", "__pycache__",
  "test-results", "playwright-report",
]);
const SYMBOL_TYPES = new Set([
  "function_declaration",
  "generator_function_declaration",
  "class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "enum_declaration",
  "method_definition",
]);

export type ProjectSnapshot = {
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

type IndexedFile = { absolutePath: string; relativePath: string; extension: string };

type GrammarName = "typescript" | "tsx" | "javascript";

let languageCache: Map<GrammarName, Promise<Language>> | null = null;
let snapshotCache: { expiresAt: number; value: ProjectSnapshot } | null = null;
let scanInFlight: Promise<ProjectSnapshot> | null = null;
let indexedPathsCache: string[] = [];

const PATH_STOPWORDS = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "file", "files"]);

function pathTerms(value: string) {
  return [...new Set((value.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((term) => term.length > 2 && !PATH_STOPWORDS.has(term)))];
}

export function rankProjectPaths(
  paths: string[],
  context: { objective: string; plan: string[]; acceptanceCriteria: string[]; memoryReferences: string[] },
  limit = 10,
) {
  const taskText = [context.objective, ...context.plan, ...context.acceptanceCriteria].join("\n").replace(/\\/g, "/").toLowerCase();
  const taskTerms = new Set(pathTerms(taskText));
  const memories = context.memoryReferences.map((reference) => reference.replace(/\\/g, "/").toLowerCase());
  const uniquePaths = [...new Set(paths.map((filePath) => filePath.replace(/\\/g, "/")))];

  return uniquePaths
    .map((filePath) => {
      const normalized = filePath.toLowerCase();
      const terms = pathTerms(filePath);
      const overlap = terms.filter((term) => taskTerms.has(term)).length;
      const literalMention = taskText.includes(normalized);
      const memoryReference = memories.some((memory) => memory.includes(normalized));
      return {
        filePath,
        score: overlap * 5 + (literalMention ? 100 : 0) + (memoryReference ? 40 : 0),
      };
    })
    .sort((left, right) => right.score - left.score || left.filePath.localeCompare(right.filePath))
    .slice(0, Math.max(0, limit))
    .map((candidate) => candidate.filePath);
}

export function getIndexedProjectPaths() {
  return [...indexedPathsCache];
}

async function getLanguage(name: GrammarName) {
  if (!languageCache) languageCache = new Map();
  let pending = languageCache.get(name);
  if (!pending) {
    pending = (async () => {
      await Parser.init();
      return Language.load(fileURLToPath(wasmURL(name)));
    })();
    languageCache.set(name, pending);
  }
  return pending;
}

async function walkWorkspace(): Promise<{ files: IndexedFile[]; truncated: boolean }> {
  const files: IndexedFile[] = [];
  let truncated = false;

  async function visit(directory: string) {
    if (files.length >= MAX_FILES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) {
          await visit(path.join(directory, entry.name));
        }
        continue;
      }
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      const absolutePath = path.join(directory, entry.name);
      const extension = path.extname(entry.name).toLowerCase();
      if (!INDEXABLE_EXTENSIONS.has(extension)) continue;
      files.push({
        absolutePath,
        relativePath: path.relative(ROOT, absolutePath).split(path.sep).join("/"),
        extension,
      });
    }
  }

  await visit(ROOT);
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return { files, truncated };
}

function languageForExtension(extension: string): GrammarName {
  if (extension === ".tsx") return "tsx";
  if (extension === ".ts") return "typescript";
  return "javascript";
}

export async function getTreeSitterLanguage(extension: string) {
  return getLanguage(languageForExtension(extension));
}

function collectAstEvidence(
  source: string,
  rootNode: NonNullable<ReturnType<Parser["parse"]>>["rootNode"],
) {
  let symbols = 0;
  let imports = 0;
  let parseErrors = 0;
  const modules: string[] = [];
  if (rootNode.hasError) parseErrors = 1;

  const stack = [rootNode];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (SYMBOL_TYPES.has(current.type)) symbols += 1;
    if (current.type === "import_statement" || current.type === "export_statement") {
      const statement = source.slice(current.startIndex, current.endIndex);
      const match = /(?:from\s*|import\s*)["']([^"']+)["']/.exec(statement);
      if (match?.[1]) {
        imports += 1;
        modules.push(match[1]);
      }
    }
    for (let childIndex = current.childCount - 1; childIndex >= 0; childIndex -= 1) {
      const child = current.child(childIndex);
      if (child) stack.push(child);
    }
  }

  return { symbols, imports, parseErrors, modules };
}

async function gitOutput(args: string[]) {
  try {
    const { stdout } = await execFileAsync("git", [
      "--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], {
      cwd: ROOT,
      timeout: 1_800,
      maxBuffer: 96_000,
      windowsHide: true,
      env: {
        NODE_ENV: process.env.NODE_ENV ?? "development",
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return stdout.toString().trim();
  } catch {
    return null;
  }
}

async function scanWorkspace(): Promise<ProjectSnapshot> {
  const startedAt = Date.now();
  const { files, truncated } = await walkWorkspace();
  indexedPathsCache = files.map((file) => file.relativePath);
  const languageCounts: Record<string, number> = {};
  for (const file of files) {
    languageCounts[file.extension.slice(1)] = (languageCounts[file.extension.slice(1)] ?? 0) + 1;
  }

  let astFilesParsed = 0;
  let symbolCount = 0;
  let dependencyEdges = 0;
  let parseErrors = 0;
  let parserAvailable = false;
  const moduleCounts = new Map<string, number>();
  const astFiles = files.filter((file) => AST_EXTENSIONS.has(file.extension)).slice(0, MAX_AST_FILES);

  try {
    for (const file of astFiles) {
      let source: string;
      try {
        const buffer = await readFile(file.absolutePath);
        if (buffer.byteLength > MAX_SOURCE_BYTES) continue;
        source = buffer.toString("utf8");
      } catch {
        continue;
      }

      const language = await getLanguage(languageForExtension(file.extension));
      const parser = new Parser();
      try {
        parser.setLanguage(language);
        const tree = parser.parse(source);
        if (!tree) continue;
        const evidence = collectAstEvidence(source, tree.rootNode);
        astFilesParsed += 1;
        symbolCount += evidence.symbols;
        dependencyEdges += evidence.imports;
        parseErrors += evidence.parseErrors;
        for (const moduleName of evidence.modules) {
          moduleCounts.set(moduleName, (moduleCounts.get(moduleName) ?? 0) + 1);
        }
        tree.delete();
        parserAvailable = true;
      } finally {
        parser.delete();
      }
    }
  } catch {
    parserAvailable = astFilesParsed > 0;
  }

  const [branch, gitStatus] = await Promise.all([
    gitOutput(["branch", "--show-current"]),
    gitOutput(["status", "--porcelain"]),
  ]);
  const topModules = [...moduleCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 6)
    .map(([name, count]) => ({ name, count }));

  return {
    rootName: path.basename(ROOT),
    filesIndexed: files.length,
    sourceFiles: files.filter((file) => SOURCE_EXTENSIONS.has(file.extension)).length,
    astFilesParsed,
    symbolCount,
    dependencyEdges,
    parseErrors,
    branch: branch || null,
    workingTreeChanges: gitStatus === null ? null : gitStatus ? gitStatus.split(/\r?\n/).length : 0,
    languageCounts,
    topModules,
    sampleFiles: files.slice(0, 7).map((file) => file.relativePath),
    parserAvailable,
    truncated,
    scanningMs: Date.now() - startedAt,
    indexedAt: new Date().toISOString(),
  };
}

export async function inspectProject(options: { refresh?: boolean } = {}): Promise<ProjectSnapshot> {
  if (!options.refresh && snapshotCache && snapshotCache.expiresAt > Date.now()) {
    return snapshotCache.value;
  }
  if (scanInFlight) return scanInFlight;

  scanInFlight = scanWorkspace();
  try {
    const value = await scanInFlight;
    snapshotCache = { value, expiresAt: Date.now() + 30_000 };
    return value;
  } finally {
    scanInFlight = null;
  }
}
