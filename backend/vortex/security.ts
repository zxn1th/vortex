import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { WORKSPACE_ROOT } from "../workspace-root";

const SENSITIVE_KEY = /(secret|password|token|api[_-]?key|credential|authorization|private[_-]?key)/i;
const SECRET_TEXT_PATTERNS = [
  /\b(?:ghp|github_pat|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/gi,
  /((?:DATABASE_URL|DIRECT_URL|REDIS_URL|MONGODB_URI|AWS_SECRET_ACCESS_KEY|STRIPE_SECRET_KEY|GITHUB_TOKEN|OPENAI_API_KEY)\s*[:=]\s*)["']?[^\s"',}]+/gi,
  /((?:api[_-]?key|secret|password|token)\s*[:=]\s*)["']?[^\s"',}]+/gi,
];

export function redactSensitiveText(value: string) {
  return SECRET_TEXT_PATTERNS.reduce((text, pattern, index) => {
    if (index === 5 || index === 6) return text.replace(pattern, "$1[REDACTED]");
    return text.replace(pattern, "[REDACTED]");
  }, value);
}

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 7) return "[nested value omitted]";
  if (typeof value === "string") return redactSensitiveText(value.slice(0, 16_000));
  if (Array.isArray(value)) return value.slice(0, 150).map((item) => redactSensitiveValue(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).slice(0, 150).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactSensitiveValue(item, depth + 1),
      ]),
    );
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Static workspace security scanner                                   */
/* ------------------------------------------------------------------ */

export type SecurityFinding = { file: string; rule: string; line: number };

export type SecurityScanResult = {
  ok: boolean;
  exitCode: 0 | 1;
  findingsCount: number;
  findings: SecurityFinding[];
  filesScanned: number;
  durationMs: number;
};

const SCAN_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs",
  ".json", ".yml", ".yaml", ".toml", ".sh",
]);
const SCAN_IGNORED_DIRECTORIES = new Set([
  "node_modules", ".next", ".git", ".vortex", ".turbo", ".vercel", "dist",
  "build", "coverage", "out", "vendor", "target", "__pycache__",
  "test-results", "playwright-report",
]);
const SCAN_IGNORED_FILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);
const MAX_SCAN_FILES = 2_000;
const MAX_SCAN_BYTES = 400_000;

type SecurityRule = { id: string; test: (line: string) => boolean };

/**
 * Hardcoded secrets: provider-shaped tokens, bearer tokens, or a credential-like key
 * assigned to a long literal value. Environment lookups and redaction markers are not findings.
 */
const HARDCODED_SECRET_LITERAL =
  /(api[_-]?key|secret|password|token|private[_-]?key)\s*[:=]\s*["'][A-Za-z0-9_\-/+=.]{12,}["']/i;
const TOKEN_SHAPES = [
  /\b(?:ghp|github_pat|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i,
];

const UNSAFE_EXEC_RULES: Array<{ id: string; pattern: RegExp }> = [
  { id: "unsafe-exec:child_process.exec", pattern: /(^|[^\w.])exec\s*\(/ },
  { id: "unsafe-exec:execSync", pattern: /\bexecSync\s*\(/ },
  { id: "unsafe-exec:shell-true", pattern: /shell\s*:\s*true/ },
  { id: "unsafe-exec:eval", pattern: /(^|[^\w.])eval\s*\(/ },
  { id: "unsafe-exec:new-Function", pattern: /new\s+Function\s*\(/ },
];

const RAW_SQL_RULES: Array<{ id: string; pattern: RegExp }> = [
  // sql.raw(...) receiving interpolation or concatenation.
  { id: "raw-sql:sql.raw-interpolation", pattern: /\bsql\.raw\s*\([^)]*(\$\{|\+)/ },
  // execute(`...`) with a bare template literal instead of the sql tag.
  { id: "raw-sql:execute-template-literal", pattern: /\.execute\s*\(\s*`/ },
  // A SQL statement template literal with interpolation that is not a sql`` tag.
  { id: "raw-sql:untagged-statement-interpolation", pattern: /(?<!sql)`\s*(select|insert|update|delete|drop|alter|truncate)\b[^`]*\$\{/i },
  // String concatenation building a statement passed to the sql tag/function.
  { id: "raw-sql:sql-call-concatenation", pattern: /\bsql\s*\(\s*["'`][^)]*\+/ },
];

const RULES: SecurityRule[] = [
  {
    id: "hardcoded-secret",
    test: (line) => {
      if (/process\.env|\[REDACTED\]|placeholder|example/i.test(line)) return false;
      return HARDCODED_SECRET_LITERAL.test(line) || TOKEN_SHAPES.some((pattern) => pattern.test(line));
    },
  },
  ...UNSAFE_EXEC_RULES.map((rule) => ({ id: rule.id, test: (line: string) => rule.pattern.test(line) })),
  ...RAW_SQL_RULES.map((rule) => ({ id: rule.id, test: (line: string) => rule.pattern.test(line) })),
];

function isCommentLine(line: string) {
  const trimmed = line.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*") || trimmed.startsWith("#");
}

export async function listScannableFiles(root: string) {
  const files: string[] = [];
  async function visit(directory: string) {
    if (files.length >= MAX_SCAN_FILES) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= MAX_SCAN_FILES) return;
      if (entry.isDirectory()) {
        if (!SCAN_IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) {
          await visit(path.join(directory, entry.name));
        }
        continue;
      }
      if (!entry.isFile() || entry.name.startsWith(".") || SCAN_IGNORED_FILES.has(entry.name)) continue;
      if (!SCAN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      files.push(path.join(directory, entry.name));
    }
  }
  await visit(root);
  return files.sort();
}

export function scanSource(relativeFile: string, source: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || isCommentLine(line)) continue;
    for (const rule of RULES) {
      if (rule.test(line)) findings.push({ file: relativeFile, rule: rule.id, line: index + 1 });
    }
  }
  return findings;
}

export async function scanWorkspaceSecurity(options: { root?: string } = {}): Promise<SecurityScanResult> {
  const startedAt = Date.now();
  const root = options.root ?? WORKSPACE_ROOT;
  const files = await listScannableFiles(root);
  const findings: SecurityFinding[] = [];
  let filesScanned = 0;

  for (const file of files) {
    let buffer: Buffer;
    try {
      buffer = await readFile(file);
    } catch {
      continue;
    }
    if (buffer.byteLength > MAX_SCAN_BYTES) continue;
    filesScanned += 1;
    const relative = path.relative(root, file).split(path.sep).join("/");
    findings.push(...scanSource(relative, buffer.toString("utf8")));
  }

  return {
    ok: findings.length === 0,
    exitCode: findings.length === 0 ? 0 : 1,
    findingsCount: findings.length,
    findings: findings.slice(0, 200),
    filesScanned,
    durationMs: Date.now() - startedAt,
  };
}
