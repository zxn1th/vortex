import { createHash } from "node:crypto";

const MAX_SESSIONS = 32;
const MAX_ENTRIES_PER_SESSION = 32;
const SESSION_TTL_MS = 30 * 60 * 1_000;
const MAX_CHARS_PER_SESSION = 1_000_000;
const MAX_CACHED_CHARS = 16_000_000;

type CachedFileRead = { ref: string; filePath: string; hash: string; content: string; updatedAt: number };
type SessionReadCache = { updatedAt: number; characters: number; entries: Map<string, CachedFileRead>; paths: Map<string, string> };

const sessions = new Map<string, SessionReadCache>();
let cachedCharacters = 0;

function deleteSession(sessionId: string) {
  const session = sessions.get(sessionId);
  if (session) cachedCharacters -= session.characters;
  sessions.delete(sessionId);
}

function pruneExpired(now: number) {
  for (const [sessionId, session] of sessions) {
    if (now - session.updatedAt > SESSION_TTL_MS) deleteSession(sessionId);
  }
}

function getSession(sessionId: string, now: number) {
  pruneExpired(now);
  let session = sessions.get(sessionId);
  if (!session) {
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value as string | undefined;
      if (oldest) deleteSession(oldest);
    }
    session = { updatedAt: now, characters: 0, entries: new Map(), paths: new Map() };
    sessions.set(sessionId, session);
  }
  session.updatedAt = now;
  sessions.delete(sessionId);
  sessions.set(sessionId, session);
  return session;
}

function removeEntry(session: SessionReadCache, ref: string) {
  const entry = session.entries.get(ref);
  if (!entry) return;
  session.entries.delete(ref);
  session.characters -= entry.content.length;
  cachedCharacters -= entry.content.length;
  if (session.paths.get(entry.filePath) === ref) session.paths.delete(entry.filePath);
}

export function rememberFileRead(sessionId: string, filePath: string, content: string, now = Date.now()) {
  const session = getSession(sessionId, now);
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  const previousRef = session.paths.get(filePath);
  const previous = previousRef ? session.entries.get(previousRef) : undefined;
  if (previous?.hash === hash) {
    previous.updatedAt = now;
    session.updatedAt = now;
    return { ref: previous.ref, hash, unchanged: true };
  }

  const ref = `read-${createHash("sha256").update(`${filePath}\0${hash}`, "utf8").digest("hex").slice(0, 20)}`;
  if (content.length > MAX_CHARS_PER_SESSION) return { ref, hash, unchanged: false, cached: false };
  while (session.entries.size >= MAX_ENTRIES_PER_SESSION || session.characters + content.length > MAX_CHARS_PER_SESSION) {
    const oldestRef = session.entries.keys().next().value as string | undefined;
    if (!oldestRef) break;
    removeEntry(session, oldestRef);
  }
  while (cachedCharacters + content.length > MAX_CACHED_CHARS) {
    const oldestSessionId = sessions.keys().next().value as string | undefined;
    const oldestSession = oldestSessionId ? sessions.get(oldestSessionId) : undefined;
    const oldestRef = oldestSession?.entries.keys().next().value as string | undefined;
    if (!oldestSession || !oldestRef) break;
    removeEntry(oldestSession, oldestRef);
  }
  if (cachedCharacters + content.length > MAX_CACHED_CHARS) return { ref, hash, unchanged: false, cached: false };
  const entry: CachedFileRead = { ref, filePath, hash, content, updatedAt: now };
  session.entries.set(ref, entry);
  session.paths.set(filePath, ref);
  session.characters += content.length;
  cachedCharacters += content.length;
  return { ref, hash, unchanged: false, cached: true };
}

export function expandReadRef(sessionId: string, ref: string, now = Date.now()) {
  const session = sessions.get(sessionId);
  if (!session || now - session.updatedAt > SESSION_TTL_MS) {
    deleteSession(sessionId);
    return null;
  }
  const entry = session.entries.get(ref);
  if (!entry) return null;
  session.updatedAt = now;
  entry.updatedAt = now;
  sessions.delete(sessionId);
  sessions.set(sessionId, session);
  session.entries.delete(ref);
  session.entries.set(ref, entry);
  return { filePath: entry.filePath, hash: entry.hash, content: entry.content };
}

export function outlineFileContent(content: string, maximumLines = 150) {
  const lines = content.split(/\r?\n/);
  if (lines.length <= maximumLines) return { content, lineCount: lines.length, outline: false };

  const selected = new Set<number>();
  for (let index = 0; index < Math.min(24, lines.length); index += 1) selected.add(index);
  const declaration = /^\s{0,2}(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|enum|namespace|const|let|var)\b|^\s{0,2}export\s*\{/;
  for (let index = 24; index < lines.length && selected.size < 96; index += 1) {
    if (declaration.test(lines[index] ?? "")) selected.add(index);
  }
  for (let index = Math.max(24, lines.length - 8); index < lines.length; index += 1) selected.add(index);

  const output: string[] = [];
  let previous = -1;
  for (const index of [...selected].sort((left, right) => left - right)) {
    if (previous !== -1 && index > previous + 1) {
      output.push(`[lines ${previous + 2}-${index} elided - request readFile with startLine/endLine]`);
    }
    output.push(`${index + 1}: ${lines[index] ?? ""}`);
    previous = index;
  }
  return { content: output.join("\n"), lineCount: lines.length, outline: true };
}
