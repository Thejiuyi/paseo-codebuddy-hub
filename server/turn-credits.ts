import fsSync, { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TurnCredits } from "../shared/timeline.ts";

interface PaseoApiLike {
  agents?: {
    ref?: (agentId: string) => { refresh?: () => Promise<unknown> } | undefined;
    list?: () => Promise<unknown>;
  };
}

interface HookAgent {
  id: string;
  provider?: string;
  cwd?: string;
}

interface TurnStart {
  at: number;
  filePath: string | null;
  offset: number;
  sessionId: string | null;
}

interface LogLine {
  type?: string;
  role?: string;
  timestamp?: number;
  usageByCategory?: unknown;
  providerData?: {
    conversationRequestId?: string;
    messageId?: string;
    stepSeq?: number;
    requestModelId?: string;
    model?: string;
    rawUsage?: { credit?: number | string | null };
    usage?: unknown;
  };
}

interface CreditSample {
  key: string;
  credit: number;
  model?: string;
}

const starts = new Map<string, TurnStart>();
const sessionCache = new Map<string, string | null>();

function projectsRoot(): string {
  return (
    process.env.CODEBUDDY_PROJECTS_DIR?.trim() ||
    path.join(os.homedir(), ".codebuddy", "projects")
  );
}

function encodeCwd(cwd: string): string {
  return cwd
    .replaceAll("\\", "/")
    .replace(/[/:]+/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-");
}

function normalizeProjectDirName(cwd: string): string {
  return cwd
    .replace(/[/\\:]/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .replace(/-+/g, "-");
}

function candidateProjectDirs(root: string, cwd?: string): string[] {
  if (!cwd) return [];
  let canonical = cwd;
  try {
    canonical = fsSync.realpathSync(cwd);
  } catch {
    canonical = cwd;
  }
  const exact = normalizeProjectDirName(canonical);
  const winDriveLower = exact.replace(/^([A-Z])(?=-|$)/, (letter) => letter.toLowerCase());
  const legacy = encodeCwd(cwd);
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const name of [winDriveLower, exact, legacy]) {
    if (!name) continue;
    const full = path.join(root, name);
    if (!seen.has(full)) {
      seen.add(full);
      dirs.push(full);
    }
  }
  return dirs;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function unwrapSessionId(raw: unknown): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("plugin:")) {
      try {
        const parsed = JSON.parse(trimmed.slice("plugin:".length)) as unknown;
        if (isPlainObject(parsed)) {
          const data = isPlainObject(parsed.data) ? parsed.data : null;
          return unwrapSessionId(data?.sessionId ?? parsed.sessionId);
        }
      } catch {
        return null;
      }
      return null;
    }
    return trimmed;
  }
  if (isPlainObject(raw)) {
    const metadata = isPlainObject(raw.metadata) ? raw.metadata : null;
    const fromMeta = unwrapSessionId(metadata?.pluginProviderPersistence);
    if (fromMeta) return fromMeta;
    const data = isPlainObject(raw.data) ? raw.data : null;
    const fromData = unwrapSessionId(data?.sessionId);
    if (fromData) return fromData;
    return unwrapSessionId(raw.sessionId);
  }
  return null;
}

export function noteProviderSession(agentId: string, nativeSessionId: string): void {
  const id = agentId.trim();
  const unwrapped = unwrapSessionId(nativeSessionId);
  if (id && unwrapped) {
    sessionCache.set(id, unwrapped);
  }
}

export function __resetTurnCreditsStateForTests(): void {
  starts.clear();
  sessionCache.clear();
}

function isCodeBuddyProvider(provider?: string): boolean {
  return typeof provider === "string" && /^(?:codebuddy|workbuddy)/i.test(provider);
}

/** CodeBuddy's native session id may be cached from provider events or wrapped in Paseo persistence. */
async function resolveSessionId(paseo: PaseoApiLike, agentId: string): Promise<string | null> {
  const cached = sessionCache.get(agentId);
  if (cached) return cached;
  if (typeof paseo.agents?.ref === "function") {
    try {
      const refreshed = await paseo.agents.ref(agentId)?.refresh?.();
      const agent =
        isPlainObject(refreshed) && "agent" in refreshed ? refreshed.agent : refreshed;
      if (isPlainObject(agent)) {
        const id = unwrapSessionId(agent.persistence) ?? unwrapSessionId(agent.runtimeInfo);
        if (id) {
          sessionCache.set(agentId, id);
          return id;
        }
      }
    } catch {
      // Fall back to agents.list below.
    }
  }
  if (typeof paseo.agents?.list === "function") {
    try {
      const response = await paseo.agents.list();
      const entries = Array.isArray(response)
        ? response
        : (response as { entries?: Array<{ agent?: Record<string, unknown> }> })?.entries ?? [];
      const records = entries.map((entry) =>
        entry && typeof entry === "object" && "agent" in entry ? entry.agent : entry,
      );
      const match = records.find((entry) => entry?.id === agentId);
      if (isPlainObject(match)) {
        const id = unwrapSessionId(match.persistence) ?? unwrapSessionId(match.runtimeInfo);
        if (id) {
          sessionCache.set(agentId, id);
          return id;
        }
      }
    } catch {
      return null;
    }
  }
  return null;
}

async function findSessionFile(
  paseo: PaseoApiLike,
  agent: HookAgent,
  startAt: number,
): Promise<{ filePath: string | null; sessionId: string | null }> {
  const root = projectsRoot();
  const sessionId = await resolveSessionId(paseo, agent.id);
  const dirs = candidateProjectDirs(root, agent.cwd);

  if (sessionId) {
    const candidates = [
      ...dirs.map((dir) => path.join(dir, `${sessionId}.jsonl`)),
      ...(await scanForSession(root, sessionId, dirs[0] ?? null)),
    ];
    for (const candidate of candidates) {
      try {
        await fs.access(candidate);
        return { filePath: candidate, sessionId };
      } catch {
        // Try the next location.
      }
    }
  }

  for (const dir of dirs) {
    try {
      const entries = (await fs.readdir(dir, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
        .map((entry) => path.join(dir, entry.name));
      if (entries.length === 0) continue;
      const stats = await Promise.all(
        entries.map(async (file) => ({ file, mtime: (await fs.stat(file)).mtimeMs })),
      );
      const fresh = stats.filter((entry) => entry.mtime >= startAt - 5000);
      const pick = (fresh.length ? fresh : stats).sort((a, b) => b.mtime - a.mtime)[0];
      if (pick) return { filePath: pick.file, sessionId };
    } catch {
      // Directory does not exist yet.
    }
  }
  return { filePath: null, sessionId };
}

async function scanForSession(
  root: string,
  sessionId: string,
  preferredDir: string | null,
): Promise<string[]> {
  const name = `${sessionId}.jsonl`;
  const found: string[] = [];
  let dirs: string[];
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    dirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, entry.name))
      .sort((a, b) => (a === preferredDir ? -1 : b === preferredDir ? 1 : 0));
  } catch {
    return found;
  }
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      await fs.access(candidate);
      found.push(candidate);
    } catch {
      // Keep looking.
    }
  }
  return found;
}

async function readCompleteLines(
  filePath: string,
  fromOffset: number,
): Promise<{ lines: LogLine[]; nextOffset: number; size: number }> {
  const handle = await fs.open(filePath, "r");
  try {
    const size = (await handle.stat()).size;
    const start = fromOffset > size ? 0 : fromOffset;
    if (size <= start) return { lines: [], nextOffset: start, size };
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8");
    const lastNewline = text.lastIndexOf("\n");
    if (lastNewline < 0) return { lines: [], nextOffset: start, size };
    const nextOffset = start + lastNewline + 1;
    const lines: LogLine[] = [];
    for (const raw of text.slice(0, lastNewline).split("\n")) {
      if (!raw.trim()) continue;
      try {
        lines.push(JSON.parse(raw) as LogLine);
      } catch {
        // Partial or malformed line; ignore.
      }
    }
    return { lines, nextOffset, size };
  } finally {
    await handle.close();
  }
}

function creditOf(line: LogLine): number | null {
  const value = line.providerData?.rawUsage?.credit;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function requestIdOf(line: LogLine): string | null {
  return line.providerData?.conversationRequestId ?? null;
}

function sampleKey(line: LogLine, requestId: string): string {
  const data = line.providerData;
  return `${requestId}:${data?.messageId ?? ""}:${data?.stepSeq ?? ""}`;
}

function aggregate(lines: LogLine[], startAt: number, offsetWasKnown: boolean): TurnCredits | null {
  const filtered = offsetWasKnown
    ? lines
    : lines.filter((line) => typeof line.timestamp !== "number" || line.timestamp >= startAt - 2000);

  let targetRequestId: string | null = null;
  for (const line of filtered) {
    if (line.type === "message" && line.role === "user") {
      const id = requestIdOf(line);
      if (id) targetRequestId = id;
    }
  }
  if (!targetRequestId) {
    for (let i = filtered.length - 1; i >= 0; i--) {
      const id = requestIdOf(filtered[i]);
      if (id) {
        targetRequestId = id;
        break;
      }
    }
  }
  if (!targetRequestId) return null;

  const samples = new Map<string, CreditSample>();
  for (const line of filtered) {
    if (requestIdOf(line) !== targetRequestId) continue;
    const credit = creditOf(line);
    if (credit === null) continue;
    const data = line.providerData;
    const key = sampleKey(line, targetRequestId);
    if (!samples.has(key)) {
      samples.set(key, {
        key,
        credit,
        model: data?.requestModelId || data?.model,
      });
    }
  }

  if (samples.size === 0) {
    const usedModel = filtered.some((line) => line.providerData?.rawUsage || line.providerData?.usage);
    if (!usedModel) return null;
    return {
      credits: null,
      calls: 0,
      status: "completed",
      note: "Credits not reported",
    };
  }
  let credits = 0;
  let model: string | undefined;
  for (const sample of samples.values()) {
    credits += sample.credit;
    model ??= sample.model;
  }
  return {
    credits: Math.round(credits * 10000) / 10000,
    calls: samples.size,
    ...(model ? { model } : {}),
    status: "completed",
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Records where the CodeBuddy session log stood when a Paseo turn began. */
export async function noteTurnStart(paseo: PaseoApiLike, agent: HookAgent, at: number): Promise<void> {
  if (!isCodeBuddyProvider(agent.provider)) return;
  const root = projectsRoot();
  const sessionId = await resolveSessionId(paseo, agent.id);
  const dirs = candidateProjectDirs(root, agent.cwd);
  let filePath: string | null = null;
  let offset = 0;
  if (sessionId) {
    const candidates = [
      ...dirs.map((dir) => path.join(dir, `${sessionId}.jsonl`)),
      ...(await scanForSession(root, sessionId, dirs[0] ?? null)),
    ];
    for (const candidate of candidates) {
      try {
        offset = (await fs.stat(candidate)).size;
        filePath = candidate;
        break;
      } catch {
        // Session file may be created by the first turn; resolved again at turn end.
      }
    }
  }
  starts.set(agent.id, { at, filePath, offset, sessionId });
}

/**
 * Reads the CodeBuddy lines produced by the just-finished turn and sums
 * `providerData.rawUsage.credit` across its model calls (including subagents).
 */
export async function collectTurnCredits(
  paseo: PaseoApiLike,
  agent: HookAgent,
  status: TurnCredits["status"],
): Promise<TurnCredits | null> {
  if (!isCodeBuddyProvider(agent.provider)) return null;
  const start = starts.get(agent.id);
  starts.delete(agent.id);
  const startAt = start?.at ?? Date.now() - 60_000;

  let filePath = start?.filePath ?? null;
  if (filePath) {
    try {
      await fs.access(filePath);
    } catch {
      filePath = null;
    }
  }
  if (!filePath) {
    const resolved = await findSessionFile(paseo, agent, startAt);
    filePath = resolved.filePath;
    if (resolved.sessionId) sessionCache.set(agent.id, resolved.sessionId);
  }
  if (!filePath) return null;

  const offsetWasKnown = Boolean(start?.filePath && start.filePath === filePath);
  let offset = offsetWasKnown ? (start?.offset ?? 0) : 0;
  const deadline = Date.now() + 3000;
  const collected: LogLine[] = [];
  let lastLineAt = 0;

  while (Date.now() < deadline) {
    try {
      const { lines, nextOffset } = await readCompleteLines(filePath, offset);
      if (lines.length > 0) {
        offset = nextOffset;
        collected.push(...lines);
        lastLineAt = Date.now();
      } else if (collected.length > 0 && Date.now() - lastLineAt >= 400) {
        break;
      }
    } catch {
      return null;
    }
    await sleep(150);
  }

  if (collected.length === 0) return null;
  const result = aggregate(collected, startAt, offsetWasKnown);
  if (!result) return null;
  return { ...result, status };
}
