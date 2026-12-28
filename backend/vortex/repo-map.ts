import { createHash } from "node:crypto";
import path from "node:path";
import { Parser } from "web-tree-sitter";
import { WORKSPACE_ROOT } from "../workspace-root";
import { readWorkspaceFile } from "./execution-engine";
import { getIndexedProjectPaths, getTreeSitterLanguage, inspectProject } from "./project-intelligence";
import { estimateTokens } from "./token-budget";

const MAX_REPO_MAP_FILES = 180;
const MAX_SOURCE_BYTES = 350_000;
const MAX_FILE_CACHE_SIZE = 256;
const SUPPORTED_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const SYMBOL_KINDS = new Map([
  ["function_declaration", "function"],
  ["generator_function_declaration", "function"],
  ["class_declaration", "class"],
  ["interface_declaration", "interface"],
  ["type_alias_declaration", "type"],
  ["enum_declaration", "enum"],
  ["method_definition", "method"],
]);
const STOPWORDS = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "file", "files"]);

export type RepoMapSymbol = {
  name: string;
  kind: string;
  signature: string;
  exported: boolean;
  exportNames: string[];
  startLine: number;
  endLine: number;
  startIndex: number;
  endIndex: number;
};

export type RepoMapFile = {
  filePath: string;
  hash: string;
  imports: string[];
  exports: string[];
  symbols: RepoMapSymbol[];
};

type SyntaxNode = NonNullable<ReturnType<Parser["parse"]>>["rootNode"];
type RankingContext = {
  objective: string;
  plan?: string[];
  acceptanceCriteria?: string[];
  memoryReferences?: string[];
};

const fileCache = new Map<string, RepoMapFile>();

function compactSignature(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function prefixBeforeNode(source: string, startIndex: number, endIndex: number) {
  return Buffer.from(source).subarray(startIndex, endIndex).toString("utf8");
}

function nodeSignature(node: SyntaxNode, prefix = "") {
  const body = node.childForFieldName("body");
  const header = body
    ? prefixBeforeNode(node.text, 0, body.startIndex - node.startIndex)
    : node.text;
  return compactSignature(`${prefix}${header}`);
}

function symbolFromNode(node: SyntaxNode, kind: string, prefix = ""): RepoMapSymbol | null {
  const name = node.childForFieldName("name")?.text.trim();
  if (!name) return null;
  return {
    name,
    kind,
    signature: nodeSignature(node, prefix),
    exported: false,
    exportNames: [],
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    startIndex: node.startIndex,
    endIndex: node.endIndex,
  };
}

function exportPrefix(isDefault: boolean) {
  return isDefault ? "export default " : "export ";
}

function declarationSymbols(declaration: SyntaxNode) {
  const kind = SYMBOL_KINDS.get(declaration.type);
  if (kind) {
    const symbol = symbolFromNode(declaration, kind);
    return symbol ? [symbol] : [];
  }

  if (declaration.type !== "lexical_declaration") return [];
  const declarationKind = declaration.children.find((child) => ["const", "let", "var"].includes(child.text))?.text ?? "const";
  return declaration.namedChildren
    .filter((child) => child.type === "variable_declarator")
    .flatMap((declarator) => {
      const nameNode = declarator.childForFieldName("name");
      if (!nameNode?.text.trim()) return [];
      const value = declarator.childForFieldName("value");
      const body = value?.childForFieldName("body");
      const type = declarator.childForFieldName("type");
      const header = body
        ? prefixBeforeNode(declarator.text, 0, body.startIndex - declarator.startIndex)
        : `${nameNode.text}${type?.text ?? ""}`;
      return [{
        name: nameNode.text.trim(),
        kind: "variable",
        signature: compactSignature(`${declarationKind} ${header}`),
        exported: false,
        exportNames: [],
        startLine: declarator.startPosition.row + 1,
        endLine: declarator.endPosition.row + 1,
        startIndex: declarator.startIndex,
        endIndex: declarator.endIndex,
      }];
    });
}

function unquoteStringNode(text: string) {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("`") && trimmed.endsWith("`")))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function addExportName(exports: Set<string>, symbol: RepoMapSymbol | undefined, name: string, isDefault = false) {
  if (!name) return;
  exports.add(name);
  if (!symbol) return;
  if (!symbol.exported) {
    symbol.exported = true;
    symbol.signature = `${exportPrefix(isDefault)}${symbol.signature}`;
  }
  if (!symbol.exportNames.includes(name)) symbol.exportNames.push(name);
}

function collectRepoEvidence(rootNode: SyntaxNode) {
  const imports = new Set<string>();
  const exports = new Set<string>();
  const symbols: RepoMapSymbol[] = [];
  const stack = [rootNode];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const kind = SYMBOL_KINDS.get(current.type);
    if (kind) {
      const symbol = symbolFromNode(current, kind);
      if (symbol) symbols.push(symbol);
    }
    if (current.type === "import_statement" || current.type === "export_statement") {
      const sourceNode = current.childForFieldName("source");
      if (sourceNode) imports.add(unquoteStringNode(sourceNode.text));
    }
    for (let childIndex = current.childCount - 1; childIndex >= 0; childIndex -= 1) {
      const child = current.child(childIndex);
      if (child) stack.push(child);
    }
  }

  for (const current of rootNode.namedChildren) {
    if (current.type !== "export_statement") continue;
    const isDefault = current.children.some((child) => child.text === "default");
    const declaration = current.childForFieldName("declaration");
    if (declaration) {
      const exportedSymbols = declarationSymbols(declaration);
      for (const exported of exportedSymbols) {
        const existing = symbols.find((symbol) => symbol.startIndex === exported.startIndex && symbol.endIndex === exported.endIndex && symbol.name === exported.name);
        const target = existing ?? exported;
        if (!existing) symbols.push(target);
        addExportName(exports, target, isDefault ? "default" : target.name, isDefault);
      }
      if (isDefault && exportedSymbols.length === 0) exports.add("default");
    }

    const exportClause = current.namedChildren.find((child) => child.type === "export_clause");
    if (exportClause) {
      for (const specifier of exportClause.namedChildren.filter((child) => child.type === "export_specifier")) {
        const localName = specifier.childForFieldName("name")?.text.trim() ?? "";
        const exportName = specifier.childForFieldName("alias")?.text.trim() || localName;
        const target = symbols.find((symbol) => symbol.name === localName);
        addExportName(exports, target, exportName);
      }
    } else if (current.children.some((child) => child.text === "*")) {
      exports.add("*");
    }
  }

  return {
    imports: [...imports].filter(Boolean).sort(),
    exports: [...exports].filter(Boolean).sort(),
    symbols: symbols.sort((left, right) => left.startIndex - right.startIndex || left.name.localeCompare(right.name)),
  };
}

function cacheFile(filePath: string, file: RepoMapFile) {
  fileCache.delete(filePath);
  fileCache.set(filePath, file);
  while (fileCache.size > MAX_FILE_CACHE_SIZE) {
    const oldest = fileCache.keys().next().value;
    if (oldest === undefined) break;
    fileCache.delete(oldest);
  }
}

export async function indexRepoSource(filePath: string, source: string): Promise<RepoMapFile> {
  const normalizedPath = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const hash = createHash("sha256").update(source).digest("hex");
  const cached = fileCache.get(normalizedPath);
  if (cached?.hash === hash) {
    cacheFile(normalizedPath, cached);
    return cached;
  }

  const extension = path.extname(normalizedPath).toLowerCase();
  const empty: RepoMapFile = { filePath: normalizedPath, hash, imports: [], exports: [], symbols: [] };
  if (!SUPPORTED_EXTENSIONS.has(extension) || Buffer.byteLength(source, "utf8") > MAX_SOURCE_BYTES) {
    cacheFile(normalizedPath, empty);
    return empty;
  }

  const language = await getTreeSitterLanguage(extension);
  const parser = new Parser();
  try {
    parser.setLanguage(language);
    const tree = parser.parse(source);
    if (!tree) {
      cacheFile(normalizedPath, empty);
      return empty;
    }
    try {
      const file = { ...empty, ...collectRepoEvidence(tree.rootNode) };
      cacheFile(normalizedPath, file);
      return file;
    } finally {
      tree.delete();
    }
  } finally {
    parser.delete();
  }
}

export async function getRepoMapIndex(options: { refresh?: boolean } = {}) {
  await inspectProject({ refresh: options.refresh });
  const paths = getIndexedProjectPaths()
    .filter((filePath) => SUPPORTED_EXTENSIONS.has(path.extname(filePath).toLowerCase()))
    .slice(0, MAX_REPO_MAP_FILES);
  const files: RepoMapFile[] = [];
  for (const filePath of paths) {
    try {
      const file = await readWorkspaceFile(filePath);
      if (file.bytes > MAX_SOURCE_BYTES) continue;
      files.push(await indexRepoSource(file.filePath, file.content));
    } catch {
      // The source index is broader than the workspace read boundary.
    }
  }
  return files;
}

function pathTerms(value: string) {
  return [...new Set((value.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((term) => term.length > 2 && !STOPWORDS.has(term)))];
}

function resolveImportPath(filePath: string, specifier: string, knownPaths: Set<string>) {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(filePath), specifier));
  const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];
  for (const extension of extensions) {
    const candidate = `${base}${extension}`;
    if (knownPaths.has(candidate)) return candidate;
  }
  return null;
}

function importProximity(filePath: string, graph: Map<string, Set<string>>, anchors: Set<string>) {
  const visited = new Set(anchors);
  const queue = [...anchors].map((anchor) => ({ filePath: anchor, distance: 0 }));
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.distance >= 3) continue;
    for (const neighbor of graph.get(current.filePath) ?? []) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      queue.push({ filePath: neighbor, distance: current.distance + 1 });
    }
  }
  if (!visited.has(filePath)) return 0;
  let distance = 0;
  const distanceQueue = [...anchors].map((anchor) => ({ filePath: anchor, distance: 0 }));
  const distanceByPath = new Map(anchors.size > 0 ? [...anchors].map((anchor) => [anchor, 0]) : []);
  while (distanceQueue.length > 0) {
    const current = distanceQueue.shift();
    if (!current) continue;
    if (current.filePath === filePath) {
      distance = current.distance;
      break;
    }
    if (current.distance >= 3) continue;
    for (const neighbor of graph.get(current.filePath) ?? []) {
      if (distanceByPath.has(neighbor)) continue;
      const nextDistance = current.distance + 1;
      distanceByPath.set(neighbor, nextDistance);
      distanceQueue.push({ filePath: neighbor, distance: nextDistance });
    }
  }
  return Math.max(0, 4 - distance);
}

export function rankRepoMapFiles(files: RepoMapFile[], context: RankingContext, limit = 10) {
  const objectiveText = [context.objective, ...(context.plan ?? []), ...(context.acceptanceCriteria ?? [])]
    .join("\n").replace(/\\/g, "/").toLowerCase();
  const objectiveTerms = new Set(pathTerms(objectiveText));
  const memories = (context.memoryReferences ?? []).map((reference) => reference.replace(/\\/g, "/").toLowerCase());
  const knownPaths = new Set(files.map((file) => file.filePath.replace(/\\/g, "/")));
  const graph = new Map<string, Set<string>>();
  for (const file of files) {
    const filePath = file.filePath.replace(/\\/g, "/");
    if (!graph.has(filePath)) graph.set(filePath, new Set());
    for (const specifier of file.imports) {
      const resolved = resolveImportPath(filePath, specifier, knownPaths);
      if (!resolved) continue;
      graph.get(filePath)?.add(resolved);
      if (!graph.has(resolved)) graph.set(resolved, new Set());
      graph.get(resolved)?.add(filePath);
    }
  }

  const scored = files.map((file) => {
    const filePath = file.filePath.replace(/\\/g, "/");
    const searchable = `${filePath} ${file.symbols.map((symbol) => `${symbol.name} ${symbol.signature}`).join(" ")} ${file.exports.join(" ")}`.toLowerCase();
    const terms = pathTerms(searchable);
    const overlap = terms.filter((term) => objectiveTerms.has(term)).length;
    const literalMention = objectiveText.includes(filePath.toLowerCase());
    const symbolMention = file.symbols.some((symbol) => symbol.name.length > 2 && objectiveText.includes(symbol.name.toLowerCase()));
    const memoryReference = memories.some((memory) => memory.includes(filePath.toLowerCase()));
    const objectiveScore = overlap * 5 + (literalMention ? 100 : 0) + (symbolMention ? 60 : 0) + (memoryReference ? 40 : 0);
    return { file, filePath, objectiveScore, literalMention, symbolMention, memoryReference };
  });

  const anchors = new Set(scored
    .filter((candidate) => candidate.literalMention || candidate.symbolMention || candidate.memoryReference)
    .map((candidate) => candidate.filePath));
  if (anchors.size === 0) {
    const topScore = Math.max(0, ...scored.map((candidate) => candidate.objectiveScore));
    if (topScore > 0) {
      for (const candidate of scored) if (candidate.objectiveScore === topScore) anchors.add(candidate.filePath);
    }
  }

  return scored
    .map((candidate) => ({ ...candidate, proximity: importProximity(candidate.filePath, graph, anchors) }))
    .sort((left, right) => right.objectiveScore - left.objectiveScore || right.proximity - left.proximity || left.filePath.localeCompare(right.filePath))
    .slice(0, Math.max(0, limit))
    .map(({ file }) => file);
}

export function renderRepoMap(files: RepoMapFile[], budget = 1_500) {
  const safeBudget = Math.max(0, Math.floor(budget));
  const lines: string[] = [];
  let complete = true;
  const append = (line: string) => {
    const candidate = [...lines, line].join("\n");
    if (estimateTokens(candidate) > safeBudget) return false;
    lines.push(line);
    return true;
  };

  if (!append("Repository map")) return { text: "", tokenEstimate: 0, fileCount: 0, complete: false };
  let fileCount = 0;
  outer: for (const file of files) {
    if (!append(`- ${file.filePath}`)) {
      complete = false;
      break;
    }
    fileCount += 1;
    if (file.exports.length > 0 && !append(`  exports: ${file.exports.join(", ")}`)) {
      complete = false;
      break;
    }
    if (file.imports.length > 0 && !append(`  imports: ${file.imports.slice(0, 6).join(", ")}`)) {
      complete = false;
      break;
    }
    for (const symbol of file.symbols) {
      if (!append(`  - ${symbol.signature}`)) {
        complete = false;
        break outer;
      }
    }
  }

  const text = lines.join("\n");
  return { text, tokenEstimate: estimateTokens(text), fileCount, complete };
}
