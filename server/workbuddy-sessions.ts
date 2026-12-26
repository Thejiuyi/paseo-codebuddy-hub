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

const SESSION_HEAD_BYTES = 262_144;

function workbuddyRoots(): WorkBuddyRootConfig[] {
  const home = os.homedir();
  return [
    {
      edition: "cn",
      label: "CN",
      root:
        process.env.CODEBUDDY_CREDITS_WORKBUDDY_CN_DIR?.trim() ||
        path.join(home, ".workbuddy"),
    },
    {
      edition: "intl",
      label: "INTL",
      root:
        process.env.CODEBUDDY_CREDITS_WORKBUDDY_INTL_DIR?.trim() ||
        path.join(home, ".workbuddy-ai"),
    },
  ];
}

function projectsDir(rootConfig: WorkBuddyRootConfig): string {
  return path.join(rootConfig.root, "projects");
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
    const length = Math.min(stat.size, SESSION_HEAD_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, 0);
    const text = buffer.toString("utf8");
    let cwd: string | null = null;
    let title: string | null = null;
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!cwd && typeof entry.cwd === "string" && entry.cwd.trim()) {
        cwd = entry.cwd.trim();
      }
      if (!title && entry.type === "message" && entry.role === "user") {
        title = cleanTitle(extractText(entry.content));
      }
      if (cwd && title) break;
    }
    if (!cwd) return null;
    return { cwd, title };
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

function normalizeWorkspacePathBase(value: string): string {
  return value
    .replace(/[/\\:]/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .replace(/-+/g, "-");
}

function compressWorkspacePathName(cwd: string): string {
  let canonical = cwd;
  try {
    canonical = fs.realpathSync(cwd);
  } catch {
    canonical = cwd;
  }
  return normalizeWorkspacePathBase(canonical);
}

function codebuddyHomeDir(): string {
  return process.env.CODEBUDDY_CONFIG_DIR?.trim() || path.join(os.homedir(), ".codebuddy");
}

async function copyIntoCodeBuddyStore(
  sourceFile: string,
  sessionId: string,
  cwd: string,
): Promise<void> {
  const targetDir = path.join(
    codebuddyHomeDir(),
    "projects",
    compressWorkspacePathName(cwd),
  );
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

function normalizeCwdForCompare(value: string): string {
  let resolved = path.resolve(value);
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
): Promise<{ cwd: string } | null> {
  let index = await getSessionIndex(false);
  let matches = index.filter((session) => session.id === sessionId);
  if (matches.length === 0) {
    index = await getSessionIndex(true);
    matches = index.filter((session) => session.id === sessionId);
  }
  const record = matches
    .filter((session) => session.cwdExists)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)[0];
  if (!record) return null;
  try {
    await fsp.access(record.cwd);
  } catch {
    return null;
  }
  await copyIntoCodeBuddyStore(record.file, sessionId, record.cwd);
  return { cwd: record.cwd };
}
