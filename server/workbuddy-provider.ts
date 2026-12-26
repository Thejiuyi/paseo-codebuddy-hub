import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import type { AcpConnector, AcpStream, AcpStreamMessage } from "@getpaseo/plugin/server/acp";
import { readCurrentRegionEnv, type CodeBuddyInternetEnvironment } from "./accounts.ts";
import {
  ensureWorkBuddySessionCopied,
  listWorkBuddySessionsForAcp,
} from "./workbuddy-sessions.ts";

function findInPath(names: string[]): string | null {
  const rawPath = process.env.PATH ?? process.env.Path ?? "";
  for (const dir of rawPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Ignore unreadable PATH entries.
      }
    }
  }
  return null;
}

function spawnCodeBuddyAcp(
  regionEnv: CodeBuddyInternetEnvironment | null,
): ChildProcessWithoutNullStreams {
  const isWin = process.platform === "win32";
  const override = process.env.CODEBUDDY_CLI?.trim();
  const resolved =
    override && fs.existsSync(override)
      ? override
      : findInPath(isWin ? ["codebuddy.cmd", "codebuddy.exe", "codebuddy"] : ["codebuddy"]);
  const env: NodeJS.ProcessEnv = { ...process.env, NO_BROWSER: "true" };
  if (regionEnv && !(env.CODEBUDDY_BASE_URL ?? "").trim()) {
    env.CODEBUDDY_INTERNET_ENVIRONMENT = regionEnv;
  }
  return spawnProcess(resolved || "codebuddy", ["--acp"], {
    cwd: os.homedir(),
    env,
    stdio: "pipe",
    windowsHide: true,
  });
}

interface JsonRpcEnvelope {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown> | null;
  result?: unknown;
  error?: unknown;
}

function asEnvelope(value: unknown): JsonRpcEnvelope | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as JsonRpcEnvelope;
}

/**
 * ACP connector around the CodeBuddy CLI that advertises `session/list` and serves it from
 * local WorkBuddy sessions. CodeBuddy's ACP v1 does not implement session/list itself; all other
 * ACP methods are proxied transparently, and session/load copies the WorkBuddy JSONL into
 * CodeBuddy's session store first so the real CodeBuddy CLI can replay it.
 */
export function createWorkBuddyAcpConnector(): AcpConnector {
  return async (): Promise<AcpStream> => {
    const regionEnv = await readCurrentRegionEnv().catch(() => null);
    const child = spawnCodeBuddyAcp(regionEnv);
    const pendingMethods = new Map<string, string>();
    let controller: ReadableStreamDefaultController<AcpStreamMessage> | null = null;
    let closed = false;
    let killed = false;

    const sendToClient = (message: unknown) => {
      if (closed || !controller) return;
      try {
        controller.enqueue(message as AcpStreamMessage);
      } catch {
        // Stream already closed.
      }
    };

    const closeReadable = () => {
      if (closed) return;
      closed = true;
      try {
        controller?.close();
      } catch {
        // Already closed.
      }
    };

    const failReadable = (error: unknown) => {
      if (closed) return;
      closed = true;
      try {
        controller?.error(error);
      } catch {
        // Already closed.
      }
    };

    const killChild = () => {
      if (killed) return;
      killed = true;
      try {
        child.stdin?.end();
      } catch {
        // Ignore.
      }
      void terminateProcess(child).catch(() => {
        try {
          child.kill();
        } catch {
          // Ignore.
        }
      });
      closeReadable();
    };

    let stdoutBuffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let newlineIndex: number;
      while ((newlineIndex = stdoutBuffer.indexOf("\n")) >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (!line) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const message = asEnvelope(parsed);
        if (!message) continue;
        if (
          message.id !== undefined &&
          message.id !== null &&
          ("result" in message || "error" in message)
        ) {
          const key = String(message.id);
          const method = pendingMethods.get(key);
          pendingMethods.delete(key);
          if (
            method === "initialize" &&
            message.result &&
            typeof message.result === "object" &&
            !Array.isArray(message.result)
          ) {
            const result = message.result as Record<string, unknown>;
            const capabilities =
              result.agentCapabilities &&
              typeof result.agentCapabilities === "object" &&
              !Array.isArray(result.agentCapabilities)
                ? (result.agentCapabilities as Record<string, unknown>)
                : (((result.agentCapabilities = {}) as unknown) as Record<string, unknown>);
            const sessionCapabilities =
              capabilities.sessionCapabilities &&
              typeof capabilities.sessionCapabilities === "object" &&
              !Array.isArray(capabilities.sessionCapabilities)
                ? (capabilities.sessionCapabilities as Record<string, unknown>)
                : {};
            capabilities.sessionCapabilities = { ...sessionCapabilities, list: {} };
          }
        }
        sendToClient(parsed);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", () => {
      // CodeBuddy writes startup diagnostics to stderr; ignore them on the ACP channel.
    });
    child.on("error", (error) => {
      failReadable(error);
    });
    child.on("exit", () => {
      closeReadable();
    });

    const readable = new ReadableStream<AcpStreamMessage>({
      start(streamController) {
        controller = streamController;
      },
      cancel() {
        killChild();
      },
    });

    const writable = new WritableStream<AcpStreamMessage>({
      async write(raw) {
        if (closed) return;
        const message = asEnvelope(raw);
        if (!message) return;
        const hasId = message.id !== undefined && message.id !== null;
        const key = hasId ? String(message.id) : null;
        const method = typeof message.method === "string" ? message.method : null;

        if (method === "session/list" && key) {
          let sessions: Array<{
            sessionId: string;
            cwd: string;
            title?: string;
            updatedAt?: string;
          }> = [];
          try {
            const cwd =
              message.params && typeof message.params.cwd === "string"
                ? message.params.cwd
                : null;
            sessions = await listWorkBuddySessionsForAcp(cwd);
          } catch {
            sessions = [];
          }
          sendToClient({
            jsonrpc: "2.0",
            id: message.id,
            result: { sessions },
          });
          return;
        }

        if (method && key) pendingMethods.set(key, method);

        if (
          (method === "session/load" || method === "session/resume") &&
          message.params &&
          typeof message.params.sessionId === "string"
        ) {
          const sessionId = message.params.sessionId;
          try {
            await ensureWorkBuddySessionCopied(sessionId);
          } catch {
            // Let CodeBuddy answer for sessions it may already know.
          }
        }

        if (killed || !child.stdin || child.stdin.destroyed) {
          if (key) pendingMethods.delete(key);
          return;
        }
        try {
          child.stdin.write(`${JSON.stringify(message)}\n`);
        } catch {
          if (key) pendingMethods.delete(key);
        }
      },
      close() {
        killChild();
      },
      abort() {
        killChild();
      },
    });

    return { readable, writable };
  };
}
