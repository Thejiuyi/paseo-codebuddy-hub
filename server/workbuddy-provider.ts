import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConnection,
  ProviderConnectRequest,
  ProviderEvent,
  ProviderInput,
  ProviderLaunch,
  ProviderPersistence,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { readCurrentRegionEnv } from "./region-env.ts";
import { noteProviderSession } from "./turn-credits.ts";
import {
  ensureWorkBuddySessionCopied,
  listWorkBuddySessionsForAcp,
} from "./workbuddy-sessions.ts";

function resolveCodeBuddyCommand(): [string, ...string[]] {
  const executable = process.env.CODEBUDDY_CLI?.trim() || "codebuddy";
  return [executable, "--acp"];
}

function extractPersistenceSessionId(persistence: ProviderPersistence | undefined): string | null {
  if (
    !persistence ||
    !persistence.data ||
    typeof persistence.data !== "object" ||
    Array.isArray(persistence.data)
  ) {
    return null;
  }
  const raw = (persistence.data as Record<string, unknown>).sessionId;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

async function buildLaunchWithRegionEnv(
  launch: ProviderLaunch | undefined,
  command: readonly [string, ...string[]],
): Promise<ProviderLaunch> {
  const regionEnv = await readCurrentRegionEnv().catch(() => null);
  const env: Record<string, string> = {};
  if (launch) {
    Object.assign(env, launch.env);
  } else {
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === "string") env[key] = value;
    }
  }
  if (env.NO_BROWSER === undefined) {
    env.NO_BROWSER = "true";
  }
  if (regionEnv && !(env.CODEBUDDY_BASE_URL ?? "").trim()) {
    env.CODEBUDDY_INTERNET_ENVIRONMENT = regionEnv;
  }
  if (launch) {
    return { ...launch, env };
  }
  return { command: command[0], args: command.slice(1), env };
}

/**
 * Registers `codebuddy-code` as a command-based ACP provider so each session receives its real
 * workspace `cwd`, `env`, and `launchWrap`, while serving `session.list` / `session.open` replay
 * from local WorkBuddy desktop sessions and caching native session IDs for turn credit tracking.
 */
export function createCodeBuddyProvider(): ProviderRegistration {
  const command = resolveCodeBuddyCommand();
  const base = runAcpProvider({
    id: "codebuddy-code",
    label: "Codebuddy Code",
    description: "Tencent Cloud's official intelligent coding tool",
    icon: "assets/icon.svg",
    command,
  });

  return {
    ...base,
    async connect(request: ProviderConnectRequest): Promise<ProviderConnection> {
      const effectiveLaunch = await buildLaunchWithRegionEnv(request.launch, command);
      const baseConn = await base.connect({ ...request, launch: effectiveLaunch });
      const capabilities =
        request.capabilities.includes("session.list") &&
        !baseConn.capabilities.includes("session.list")
          ? [...baseConn.capabilities, "session.list"]
          : baseConn.capabilities;

      const listeners = new Set<(event: ProviderEvent) => void>();
      const inFlightSessions = new Map<string, AbortController>();
      const inFlightOps = new Set<Promise<void>>();
      let closed = false;

      const emit = (event: ProviderEvent) => {
        if (closed) return;
        for (const listener of listeners) {
          listener(event);
        }
      };

      const unsubscribeBase = baseConn.onEvent((event) => {
        if (event.type === "session.opened" || event.type === "session.persistence") {
          const nativeId = extractPersistenceSessionId(event.persistence);
          if (nativeId) {
            noteProviderSession(event.sessionId, nativeId);
          }
        }
        emit(event);
      });

      const handleSessions = (input: Extract<ProviderInput, { type: "sessions" }>) => {
        const controller = new AbortController();
        inFlightSessions.set(input.requestId, controller);
        const op = (async () => {
          try {
            const raw = await listWorkBuddySessionsForAcp(input.cwd ?? null);
            if (closed || controller.signal.aborted) return;
            const query = input.query?.trim().toLowerCase() ?? "";
            let filtered = query
              ? raw.filter(
                  (session) =>
                    session.sessionId.toLowerCase().includes(query) ||
                    session.cwd.toLowerCase().includes(query) ||
                    (session.title?.toLowerCase().includes(query) ?? false),
                )
              : raw;
            if (typeof input.limit === "number" && input.limit >= 0) {
              filtered = filtered.slice(0, input.limit);
            }
            emit({
              type: "sessions",
              requestId: input.requestId,
              sessions: filtered.map((session) => ({
                persistence: { version: 1, data: { sessionId: session.sessionId } },
                cwd: session.cwd,
                ...(session.title ? { title: session.title } : {}),
                ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
              })),
            });
          } catch (error) {
            if (closed || controller.signal.aborted) return;
            emit({
              type: "request.failed",
              requestId: input.requestId,
              error: { message: error instanceof Error ? error.message : String(error) },
            });
          } finally {
            if (inFlightSessions.get(input.requestId) === controller) {
              inFlightSessions.delete(input.requestId);
            }
          }
        })();
        inFlightOps.add(op);
        void op.finally(() => {
          inFlightOps.delete(op);
        });
      };

      return {
        version: baseConn.version,
        capabilities,
        async send(input: ProviderInput): Promise<void> {
          if (input.type === "sessions") {
            if (closed) {
              throw new Error("CodeBuddy provider connection is closed");
            }
            handleSessions(input);
            return;
          }
          if (input.type === "request.cancel") {
            const pending = inFlightSessions.get(input.requestId);
            if (pending) {
              inFlightSessions.delete(input.requestId);
              pending.abort();
              return;
            }
            await baseConn.send(input);
            return;
          }
          if (input.type === "session.open") {
            const nativeSessionId = extractPersistenceSessionId(input.persistence);
            if (nativeSessionId) {
              await ensureWorkBuddySessionCopied(nativeSessionId, input.config.cwd).catch((error) => {
                console.warn(
                  "[codebuddy-hub] failed to copy WorkBuddy session into CodeBuddy store:",
                  error instanceof Error ? error.message : String(error),
                );
                return null;
              });
            }
            const nextEnv: Record<string, string> = { ...input.config.env };
            if (nextEnv.NO_BROWSER === undefined) {
              nextEnv.NO_BROWSER = "true";
            }
            if (
              !(nextEnv.CODEBUDDY_BASE_URL ?? "").trim() &&
              !(effectiveLaunch.env.CODEBUDDY_BASE_URL ?? "").trim() &&
              !(nextEnv.CODEBUDDY_INTERNET_ENVIRONMENT ?? "").trim()
            ) {
              const regionEnv = await readCurrentRegionEnv().catch(() => null);
              if (regionEnv) {
                nextEnv.CODEBUDDY_INTERNET_ENVIRONMENT = regionEnv;
              }
            }
            await baseConn.send({
              ...input,
              config: { ...input.config, env: nextEnv },
            });
            return;
          }
          await baseConn.send(input);
        },
        onEvent(listener: (event: ProviderEvent) => void): () => void {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        async close(): Promise<void> {
          if (closed) return;
          closed = true;
          for (const controller of inFlightSessions.values()) {
            controller.abort();
          }
          inFlightSessions.clear();
          unsubscribeBase();
          await Promise.allSettled([...inFlightOps]);
          await baseConn.close();
          listeners.clear();
        },
      };
    },
  };
}
