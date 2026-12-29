import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

export type WorkBuddyEdition = "cn" | "intl";

interface WorkBuddyRootConfig {
  edition: WorkBuddyEdition;
  label: string;
  root: string;
}

interface SessionMeta {
  cwd: string;
  title: string | null;
}

const SESSION_HEAD_CHUNK_BYTES = 262_144;
const MAX_SESSION_HEAD_BYTES = 2 * 1024 * 1024;
const SESSION_TAIL_BYTES = 65_536;
const MAX_PROJECT_DIR_BYTES = 255;
const TRUNCATE_PROJECT_DIR_BYTES = 180;

function isWorkBuddyAiDir(dirPath: string): boolean {
  return path.basename(dirPath).toLowerCase() === ".workbuddy-ai";
}

function normalizeRootKey(dirPath: string): string {
  let resolved = path.resolve(dirPath);
  if (process.platform === "win32") resolved = resolved.toLowerCase();
  return resolved.replace(/[\\/]+$/, "");
}

export function workbuddyRoots(): WorkBuddyRootConfig[] {
  const home = os.homedir();
  const envWorkBuddyDir = process.env.WORKBUDDY_CONFIG_DIR?.trim() || null;
  const envWorkBuddyAiDir = process.env.WORKBUDDY_AI_CONFIG_DIR?.trim() || null;
  const candidates: WorkBuddyRootConfig[] = [
    {
      edition: "cn",
      label: "CN",
      root:
        process.env.CODEBUDDY_CREDITS_WORKBUDDY_CN_DIR?.trim() ||
        (envWorkBuddyDir && !isWorkBuddyAiDir(envWorkBuddyDir) ? envWorkBuddyDir : null) ||
        path.join(home, ".workbuddy"),
    },
    {
      edition: "intl",
      label: "INTL",
      root:
        process.env.CODEBUDDY_CREDITS_WORKBUDDY_INTL_DIR?.trim() ||
        envWorkBuddyAiDir ||
        (envWorkBuddyDir && isWorkBuddyAiDir(envWorkBuddyDir) ? envWorkBuddyDir : null) ||
        path.join(home, ".workbuddy-ai"),
    },
  ];
  const seen = new Set<string>();
  const deduped: WorkBuddyRootConfig[] = [];
  for (const candidate of candidates) {
    const key = normalizeRootKey(candidate.root);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(candidate);
  }
  return deduped;
}

function projectsDir(rootConfig: WorkBuddyRootConfig): string {
  return path.join(rootConfig.root, "projects");
}

function extractUserQuery(text: string): string {
  const openTag = "<user_query>";
  const closeTag = "</user_query>";
  const start = text.lastIndexOf(openTag);
  if (start === -1) return text;
  const rest = text.slice(start + openTag.length);
  const end = rest.indexOf(closeTag);
  return (end === -1 ? rest : rest.slice(0, end)).trim();
}

function readSessionHead(file: string): SessionMeta | null {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size <= 0) return null;
    let cwd: string | null = null;
    let fallbackTitle: string | null = null;
    let aiTitle: string | null = null;

    const inspectLine = (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!cwd && typeof entry.cwd === "string" && entry.cwd.trim()) {
        cwd = entry.cwd.trim();
      }
      if (entry.type === "ai-title" && typeof entry.aiTitle === "string" && entry.aiTitle.trim()) {
        const cleaned = cleanTitle(entry.aiTitle);
        if (cleaned) aiTitle = cleaned;
      }
      if (!fallbackTitle && entry.type === "message" && entry.role === "user") {
        const providerData =
          entry.providerData && typeof entry.providerData === "object" && !Array.isArray(entry.providerData)
            ? (entry.providerData as Record<string, unknown>)
            : null;
        if (providerData?.isMeta !== true) {
          const queryText = extractUserQuery(extractText(entry.content));
          fallbackTitle = cleanTitle(queryText);
        }
      }
    };

    const headLimit = Math.min(stat.size, MAX_SESSION_HEAD_BYTES);
    let offset = 0;
    let remainder = Buffer.alloc(0);
    while (offset < headLimit) {
      const length = Math.min(SESSION_HEAD_CHUNK_BYTES, headLimit - offset);
      const chunk = Buffer.alloc(length);
      const bytesRead = fs.readSync(fd, chunk, 0, length, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
      const combined =
        remainder.length > 0
          ? Buffer.concat([remainder, chunk.subarray(0, bytesRead)])
          : chunk.subarray(0, bytesRead);
      let lineStart = 0;
      for (;;) {
        const nl = combined.indexOf(0x0a, lineStart);
        if (nl === -1) break;
        inspectLine(combined.subarray(lineStart, nl).toString("utf8"));
        lineStart = nl + 1;
      }
      remainder = Buffer.from(combined.subarray(lineStart));
      if (cwd && fallbackTitle) break;
    }
    if (remainder.length > 0 && (offset >= stat.size || !cwd || !fallbackTitle)) {
      inspectLine(remainder.toString("utf8"));
    }

    if (stat.size > offset) {
      const tailStart = Math.max(offset, stat.size - SESSION_TAIL_BYTES);
      const tailLength = stat.size - tailStart;
      if (tailLength > 0) {
        const tailBuffer = Buffer.alloc(tailLength);
        const tailBytes = fs.readSync(fd, tailBuffer, 0, tailLength, tailStart);
        if (tailBytes > 0) {
          const lines = tailBuffer.subarray(0, tailBytes).toString("utf8").split("\n");
          // If reading mid-file, the first line may be truncated; JSON.parse safely skips it.
          for (const line of lines) {
            inspectLine(line);
          }
        }
      }
    }

    if (!cwd) return null;
    return { cwd, title: aiTitle ?? fallbackTitle };
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
    } else if (part && typeof part === "object") {
      const record = part as Record<string, unknown>;
      if (typeof record.text === "string") parts.push(record.text);
      else if (typeof record.content === "string") parts.push(record.content);
    }
  }
  return parts.join("\n");
}

function cleanTitle(text: string): string | null {
  let cleaned = text
    .replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, " ")
    .replace(/<session_policy[\s\S]*?<\/session_policy>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > 80) cleaned = `${cleaned.slice(0, 80)}…`;
  return cleaned;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

function djb2Base36(value: string): string {
  const buf = Buffer.from(value, "utf8");
  let hash = 5381;
  for (let i = 0; i < buf.length; i += 1) {
    hash = (33 * hash) ^ buf[i];
  }
  return (hash >>> 0).toString(36);
}

function truncateToByteLimitOnCodePoint(value: string, maxBytes: number): string {
  let bytes = 0;
  let result = "";
  for (const ch of value) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    bytes += chBytes;
    result += ch;
  }
  return result;
}

function normalizeWorkspacePathBase(value: string): string {
  return value
    .replace(/[/\\:]/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .replace(/-+/g, "-");
}

export function compressWorkspacePathName(cwd: string): string {
  let canonical = cwd;
  try {
    canonical = fs.realpathSync(cwd);
  } catch {
    canonical = cwd;
  }
  const base = normalizeWorkspacePathBase(canonical);
  if (Buffer.byteLength(base, "utf8") <= MAX_PROJECT_DIR_BYTES) return base;
  const prefix = truncateToByteLimitOnCodePoint(base, TRUNCATE_PROJECT_DIR_BYTES);
  return `${prefix}-${djb2Base36(base)}`;
}

function codebuddyHomeDir(): string {
  return process.env.CODEBUDDY_CONFIG_DIR?.trim() || path.join(os.homedir(), ".codebuddy");
}

async function copyIntoCodeBuddyStore(
  sourceFile: string,
  sessionId: string,
  dirName: string,
): Promise<void> {
  const targetDir = path.join(codebuddyHomeDir(), "projects", dirName);
  await fsp.mkdir(targetDir, { recursive: true });
  const targetFile = path.join(targetDir, `${sessionId}.jsonl`);
  let shouldCopy = true;
  try {
    const stat = await fsp.stat(targetFile);
    if (stat.isFile() && stat.size > 0) shouldCopy = false;
  } catch {
    shouldCopy = true;
  }
  if (shouldCopy) {
    const temp = `${targetFile}.${process.pid}.${Date.now()}.tmp`;
    await fsp.copyFile(sourceFile, temp);
    await fsp.rename(temp, targetFile);
  }
  const sourceMeta = sourceFile.replace(/\.jsonl$/, ".meta.json");
  const targetMeta = targetFile.replace(/\.jsonl$/, ".meta.json");
  try {
    await fsp.access(sourceMeta);
    try {
      await fsp.access(targetMeta);
    } catch {
      await fsp.copyFile(sourceMeta, targetMeta);
    }
  } catch {
    // Meta file is optional.
  }
}

interface IndexedWorkBuddySession {
  id: string;
  edition: WorkBuddyEdition;
  file: string;
  cwd: string;
  title: string | null;
  updatedAtMs: number;
  cwdExists: boolean;
}

let sessionIndexCache: { at: number; sessions: IndexedWorkBuddySession[] } | null = null;

/** @internal Clears cached session index for isolated tests. */
export function __resetSessionIndexCacheForTests(): void {
  sessionIndexCache = null;
}

function normalizeCwdForCompare(value: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync(value);
  } catch {
    resolved = path.resolve(value);
  }
  if (process.platform === "win32") resolved = resolved.toLowerCase();
  return resolved.replace(/[\\/]+$/, "");
}

async function buildSessionIndex(): Promise<IndexedWorkBuddySession[]> {
  const entries: Array<{
    edition: WorkBuddyEdition;
    id: string;
    file: string;
    updatedAtMs: number;
  }> = [];
  for (const rootConfig of workbuddyRoots()) {
    const projects = projectsDir(rootConfig);
    let projectDirs: import("node:fs").Dirent[];
    try {
      projectDirs = await fsp.readdir(projects, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const projectDir of projectDirs) {
      if (!projectDir.isDirectory()) continue;
      const dir = path.join(projects, projectDir.name);
      let files: string[];
      try {
        files = await fsp.readdir(dir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        const fullPath = path.join(dir, file);
        try {
          const stat = await fsp.stat(fullPath);
          if (!stat.isFile() || stat.size <= 0) continue;
          entries.push({
            edition: rootConfig.edition,
            id: file.slice(0, -".jsonl".length),
            file: fullPath,
            updatedAtMs: stat.mtimeMs,
          });
        } catch {
          // Skip files removed during the scan.
        }
      }
    }
  }
  const described = await mapLimit(entries, 16, async (entry) => {
    const meta = readSessionHead(entry.file);
    if (!meta?.cwd) return null;
    let cwdExists = false;
    try {
      await fsp.access(meta.cwd);
      cwdExists = true;
    } catch {
      cwdExists = false;
    }
    const session: IndexedWorkBuddySession = {
      id: entry.id,
      edition: entry.edition,
      file: entry.file,
      cwd: meta.cwd,
      title: meta.title,
      updatedAtMs: entry.updatedAtMs,
      cwdExists,
    };
    return session;
  });
  return described.filter((session): session is IndexedWorkBuddySession => session !== null);
}

async function getSessionIndex(force: boolean): Promise<IndexedWorkBuddySession[]> {
  if (!force && sessionIndexCache && Date.now() - sessionIndexCache.at < 30_000) {
    return sessionIndexCache.sessions;
  }
  const sessions = await buildSessionIndex();
  sessionIndexCache = { at: Date.now(), sessions };
  return sessions;
}

/** ACP session/list payload for WorkBuddy sessions (both editions), newest first per session id. */
export async function listWorkBuddySessionsForAcp(
  cwdFilter?: string | null,
): Promise<Array<{ sessionId: string; cwd: string; title?: string; updatedAt?: string }>> {
  const sessions = await getSessionIndex(true);
  const wantedCwd = cwdFilter ? normalizeCwdForCompare(cwdFilter) : null;
  const latestById = new Map<string, IndexedWorkBuddySession>();
  for (const session of sessions) {
    if (!session.cwdExists) continue;
    if (wantedCwd && normalizeCwdForCompare(session.cwd) !== wantedCwd) continue;
    const existing = latestById.get(session.id);
    if (!existing || session.updatedAtMs > existing.updatedAtMs) {
      latestById.set(session.id, session);
    }
  }
  return [...latestById.values()]
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .map((session) => ({
      sessionId: session.id,
      cwd: session.cwd,
      ...(session.title ? { title: session.title } : {}),
      updatedAt: new Date(session.updatedAtMs).toISOString(),
    }));
}

/** Copies a WorkBuddy session into CodeBuddy's session store before CodeBuddy loads it. */
export async function ensureWorkBuddySessionCopied(
  sessionId: string,
  targetCwd?: string | null,
): Promise<{ cwd: string } | null> {
  let index = await getSessionIndex(false);
  let matches = index.filter((session) => session.id === sessionId);
  if (matches.length === 0) {
    index = await getSessionIndex(true);
    matches = index.filter((session) => session.id === sessionId);
  }
  const normalizedTargetCwd = targetCwd?.trim() || null;
  const record = matches.sort((a, b) => {
    if (a.cwdExists !== b.cwdExists) return a.cwdExists ? -1 : 1;
    return b.updatedAtMs - a.updatedAtMs;
  })[0];
  if (!record) return null;

  const targetDirNames = new Set<string>();
  if (normalizedTargetCwd) {
    targetDirNames.add(compressWorkspacePathName(normalizedTargetCwd));
  }
  if (record.cwd && (record.cwdExists || !normalizedTargetCwd)) {
    if (record.cwdExists) {
      targetDirNames.add(compressWorkspacePathName(record.cwd));
    } else {
      try {
        await fsp.access(record.cwd);
        targetDirNames.add(compressWorkspacePathName(record.cwd));
      } catch {
        return null;
      }
    }
  }
  if (targetDirNames.size === 0) return null;

  for (const dirName of targetDirNames) {
    await copyIntoCodeBuddyStore(record.file, sessionId, dirName);
  }
  return { cwd: normalizedTargetCwd || record.cwd };
}
