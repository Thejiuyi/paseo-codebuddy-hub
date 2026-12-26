import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  RewardClaimResult,
  RewardEdition,
  RewardStatus,
  RewardStatusResult,
} from "../shared/rewards.ts";

const AUTH_FILE = "Tencent-Cloud.coding-copilot.info";

interface AuthStoreLike {
  account?: { uid?: string; domain?: string };
  auth?: {
    accessToken?: unknown;
    expiresAt?: number;
    domain?: string;
  };
}

interface CcAccountEntryLike {
  uid?: unknown;
  domain?: unknown;
  raw?: unknown;
}

interface CcAccountsFileLike {
  accounts?: Record<string, CcAccountEntryLike>;
}

interface RewardCredentials {
  token: string;
  uid?: string;
  domain?: string;
  source: string;
}

interface EncryptedAuthFile {
  path: string;
  edition: RewardEdition;
}

interface JsonEnvelope {
  code?: number;
  msg?: string;
  data?: unknown;
}

function apiBase(edition: RewardEdition): string {
  const override =
    edition === "cn"
      ? process.env.CODEBUDDY_REWARDS_CN_BASE?.trim()
      : process.env.CODEBUDDY_REWARDS_INTL_BASE?.trim();
  if (override) return override.replace(/\/+$/, "");
  return edition === "cn" ? "https://www.workbuddy.cn" : "https://www.workbuddy.ai";
}

function homeDir(): string {
  return os.homedir();
}

function extensionAuthCandidates(): string[] {
  const override = process.env.CODEBUDDY_AUTH_STORE?.trim();
  if (override) return [override];
  const home = homeDir();
  if (process.platform === "darwin") {
    return [
      path.join(
        home,
        "Library",
        "Application Support",
        "CodeBuddyExtension",
        "Data",
        "Public",
        "auth",
        AUTH_FILE,
      ),
    ];
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return [path.join(localAppData, "CodeBuddyExtension", "Data", "Public", "auth", AUTH_FILE)];
  }
  const dataHome = process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return [path.join(dataHome, "CodeBuddyExtension", "Data", "Public", "auth", AUTH_FILE)];
}

function legacyWorkBuddyAuthDir(): string {
  const home = homeDir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "CodeBuddyExtension", "Data", "Public", "auth");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return path.join(localAppData, "CodeBuddyExtension", "Data", "Public", "auth");
  }
  const dataHome = process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return path.join(dataHome, "CodeBuddyExtension", "Data", "Public", "auth");
}

function editionForDomain(domain: string | undefined): RewardEdition {
  const value = (domain ?? "").toLowerCase();
  return value.endsWith(".ai") || value.includes("workbuddy.ai") || value.includes("codebuddy.ai")
    ? "intl"
    : "cn";
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseAccountKey(accountKey?: string): { uid: string; domain: string } | null {
  const trimmed = accountKey?.trim();
  if (!trimmed) return null;
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return null;
  return { uid: trimmed.slice(0, at), domain: trimmed.slice(at + 1) };
}

function inspectPlainToken(store: AuthStoreLike): { token: string | null; expired: boolean } {
  const token = store.auth?.accessToken;
  if (typeof token !== "string" || !token.trim()) return { token: null, expired: false };
  const expiresAt = store.auth?.expiresAt;
  if (typeof expiresAt === "number" && Number.isFinite(expiresAt)) {
    const expMs = expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
    if (expMs <= Date.now()) return { token: null, expired: true };
  }
  return { token: token.trim(), expired: false };
}

function parseCcRawStore(raw: unknown): AuthStoreLike | null {
  let rawObj: unknown = raw;
  if (typeof rawObj === "string") {
    try {
      rawObj = JSON.parse(stripBom(rawObj));
    } catch {
      return null;
    }
  }
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) return null;
  return rawObj as AuthStoreLike;
}

export async function collectCredentials(
  edition: RewardEdition,
  accountKey?: string,
): Promise<{
  credentials: RewardCredentials[];
  encryptedFiles: EncryptedAuthFile[];
  hadExpired: boolean;
}> {
  const credentials: RewardCredentials[] = [];
  const encryptedFiles: EncryptedAuthFile[] = [];
  let hadExpired = false;
  const seen = new Set<string>();
  const add = (entry: RewardCredentials | null) => {
    if (!entry || seen.has(entry.token)) return;
    seen.add(entry.token);
    credentials.push(entry);
  };
  const target = parseAccountKey(accountKey);

  if (!target) {
    const envToken =
      edition === "cn"
        ? process.env.CODEBUDDY_REWARDS_CN_TOKEN?.trim()
        : process.env.CODEBUDDY_REWARDS_INTL_TOKEN?.trim();
    if (envToken) {
      add({
        token: envToken,
        uid:
          (edition === "cn"
            ? process.env.CODEBUDDY_REWARDS_CN_UID?.trim()
            : process.env.CODEBUDDY_REWARDS_INTL_UID?.trim()) || undefined,
        domain: edition === "cn" ? "www.workbuddy.cn" : "www.workbuddy.ai",
        source: "env",
      });
    }
  }

  // CodeBuddy extension login store (plaintext token, region chosen by domain).
  for (const file of extensionAuthCandidates()) {
    try {
      const parsed: unknown = JSON.parse(stripBom(await fs.readFile(file, "utf8")));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const store = parsed as AuthStoreLike;
      const domain = store.auth?.domain ?? store.account?.domain;
      if (editionForDomain(domain) !== edition) continue;
      if (target && store.account?.uid !== target.uid) continue;
      const inspected = inspectPlainToken(store);
      if (inspected.expired) hadExpired = true;
      if (!inspected.token) continue;
      add({
        token: inspected.token,
        uid: store.account?.uid,
        domain,
        source: "codebuddy-extension",
      });
    } catch {
      // Not present.
    }
  }

  // Accounts saved in cc-switch so both CN and INTL rewards can be queried regardless of active CLI account.
  try {
    const ccFilePath = path.join(homeDir(), ".cc-switch", "codebuddy_accounts.json");
    const parsed: unknown = JSON.parse(stripBom(await fs.readFile(ccFilePath, "utf8")));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const accounts = (parsed as CcAccountsFileLike).accounts ?? {};
      const orderedEntries: Array<[string, CcAccountEntryLike]> = [];
      if (accountKey && accounts[accountKey]) {
        orderedEntries.push([accountKey, accounts[accountKey]]);
      }
      for (const pair of Object.entries(accounts)) {
        if (accountKey && pair[0] === accountKey) continue;
        orderedEntries.push(pair);
      }
      for (const [, entry] of orderedEntries) {
        if (!entry || typeof entry !== "object") continue;
        const store = parseCcRawStore(entry.raw);
        if (!store) continue;
        const domain =
          store.auth?.domain ??
          store.account?.domain ??
          (typeof entry.domain === "string" ? entry.domain : undefined);
        const uid = store.account?.uid ?? (typeof entry.uid === "string" ? entry.uid : undefined);
        if (editionForDomain(domain) !== edition) continue;
        if (target && uid !== target.uid) continue;
        const inspected = inspectPlainToken(store);
        if (inspected.expired) hadExpired = true;
        if (!inspected.token) continue;
        add({
          token: inspected.token,
          uid,
          domain,
          source: "cc-switch",
        });
      }
    }
  } catch {
    // cc-switch account store is optional.
  }

  const legacyDir = legacyWorkBuddyAuthDir();
  const legacyCnFile = path.join(legacyDir, "workbuddy-desktop.info");
  const legacyIntlFile = path.join(legacyDir, "workbuddy-desktop-ai.info");
  const workbuddyFiles: Array<{ file: string; edition: RewardEdition }> = [
    { file: path.join(homeDir(), ".workbuddy", "auth", "workbuddy-desktop.info"), edition: "cn" },
    { file: legacyCnFile, edition: "cn" },
    { file: path.join(homeDir(), ".workbuddy-ai", "auth", "workbuddy-desktop-ai.info"), edition: "intl" },
    { file: legacyIntlFile, edition: "intl" },
  ];

  for (const { file, edition: fileEdition } of workbuddyFiles) {
    if (fileEdition !== edition) continue;
    try {
      const parsed: unknown = JSON.parse(stripBom(await fs.readFile(file, "utf8")));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const store = parsed as AuthStoreLike;
      if (target && store.account?.uid !== target.uid) continue;
      const inspected = inspectPlainToken(store);
      if (inspected.expired) hadExpired = true;
      if (inspected.token) {
        add({
          token: inspected.token,
          uid: store.account?.uid,
          domain: store.auth?.domain ?? store.account?.domain,
          source: path.basename(file),
        });
      } else if (
        store.auth?.accessToken &&
        typeof store.auth.accessToken === "object" &&
        "$wbEncrypted" in (store.auth.accessToken as Record<string, unknown>)
      ) {
        encryptedFiles.push({ path: file, edition });
      }
    } catch {
      // Not present.
    }
  }

  // For CN without a target accountKey, a legacy WorkBuddy desktop login may still accept the extension token as fallback.
  if (edition === "cn" && !target) {
    for (const file of extensionAuthCandidates()) {
      try {
        const parsed: unknown = JSON.parse(stripBom(await fs.readFile(file, "utf8")));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
        const store = parsed as AuthStoreLike;
        const inspected = inspectPlainToken(store);
        if (inspected.expired) hadExpired = true;
        if (!inspected.token) continue;
        add({
          token: inspected.token,
          uid: store.account?.uid,
          domain: store.auth?.domain ?? store.account?.domain,
          source: "codebuddy-extension-fallback",
        });
      } catch {
        // Ignore.
      }
    }
  }

  return { credentials, encryptedFiles, hadExpired };
}

interface HttpAttempt {
  candidate: RewardCredentials;
  httpStatus: number;
  body: JsonEnvelope | null;
  text: string;
}

async function postReward(
  edition: RewardEdition,
  endpoint: string,
  credentials: RewardCredentials[],
): Promise<{ attempt?: HttpAttempt; unauthorized: boolean; networkError?: string }> {
  let unauthorized = true;
  let networkError: string | undefined;
  for (const candidate of credentials) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let response: Response;
    try {
      response = await fetch(`${apiBase(edition)}${endpoint}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${candidate.token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(candidate.uid ? { "X-User-Id": candidate.uid } : {}),
          ...(candidate.domain ? { "X-Domain": candidate.domain } : {}),
          "User-Agent": "WorkBuddy/5.13.2",
        },
        body: "{}",
        signal: controller.signal,
      });
    } catch (error) {
      networkError =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "请求超时"
          : "无法连接到 WorkBuddy 服务";
      unauthorized = false;
      continue;
    } finally {
      clearTimeout(timeout);
    }
    const text = await response.text();
    let body: JsonEnvelope | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as JsonEnvelope;
      }
    } catch {
      body = null;
    }
    if (response.status === 401 || body?.code === 401) {
      networkError = undefined;
      continue;
    }
    unauthorized = false;
    return { attempt: { candidate, httpStatus: response.status, body, text }, unauthorized: false };
  }
  return {
    unauthorized,
    networkError,
  };
}

function missingCredentialError(
  edition: RewardEdition,
  accountKey: string | undefined,
  encryptedCount: number,
  hadExpired: boolean,
): string {
  if (hadExpired) {
    return "该账号登录态已过期，请重新登录或同步最新凭据";
  }
  if (encryptedCount > 0) {
    return edition === "intl"
      ? "只找到加密的 WorkBuddy AI 登录态，无法读取。请使用 CodeBuddy 国际版登录，或先在 WorkBuddy AI 客户端登录后重试。"
      : "只找到加密的 WorkBuddy 登录态，无法读取。请重新登录 CodeBuddy 扩展。";
  }
  if (accountKey?.trim()) {
    return "未找到该账号可用的登录凭据";
  }
  return edition === "intl" ? "未找到国际版 WorkBuddy 登录态" : "未找到 WorkBuddy 登录态";
}

export async function getRewardStatus(
  edition: RewardEdition,
  accountKey?: string,
): Promise<RewardStatusResult> {
  const { credentials, encryptedFiles, hadExpired } = await collectCredentials(edition, accountKey);
  if (credentials.length === 0) {
    return {
      ok: false,
      error: missingCredentialError(edition, accountKey, encryptedFiles.length, hadExpired),
    };
  }

  const { attempt, networkError } = await postReward(
    edition,
    "/v2/billing/meter/checkin-activity-status",
    credentials,
  );
  if (!attempt) {
    return { ok: false, error: networkError ?? "签到服务返回未授权，请重新登录" };
  }
  const { httpStatus, body } = attempt;
  if (httpStatus < 200 || httpStatus >= 300 || body?.code !== 0 || !body.data) {
    return {
      ok: false,
      error: body?.msg || `签到状态查询失败（HTTP ${httpStatus}）`,
    };
  }
  const data = body.data as Record<string, unknown>;
  const number = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
  const optionalNumber = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : value == null ? null : Number(value) || null;
  const stringOrNull = (value: unknown): string | null =>
    typeof value === "string" && value.trim() ? value : null;

  const status: RewardStatus = {
    edition,
    activityName: stringOrNull(data.activity_name),
    themeName: stringOrNull(data.theme_name),
    active: data.active === true,
    todayCheckedIn: data.today_checked_in === true,
    dailyCredit: number(data.daily_credit),
    todayCredit: number(data.today_credit),
    streakDays: Math.max(0, Math.trunc(number(data.streak_days))),
    cumulativeDays: Math.max(0, Math.trunc(number(data.cumulative_days))),
    totalCredits: optionalNumber(data.total_credits),
    startTime: stringOrNull(data.start_time),
    endTime: stringOrNull(data.end_time),
    claimButtonText: stringOrNull(data.claim_button_text),
  };
  return { ok: true, status };
}

export async function claimReward(
  edition: RewardEdition,
  accountKey?: string,
): Promise<RewardClaimResult> {
  const { credentials, encryptedFiles, hadExpired } = await collectCredentials(edition, accountKey);
  if (credentials.length === 0) {
    return {
      ok: false,
      error: missingCredentialError(edition, accountKey, encryptedFiles.length, hadExpired),
    };
  }

  const { attempt, networkError } = await postReward(
    edition,
    "/v2/billing/meter/daily-checkin",
    credentials,
  );
  if (!attempt) {
    return { ok: false, error: networkError ?? "签到服务返回未授权，请重新登录" };
  }
  const { httpStatus, body } = attempt;
  const message = body?.msg || undefined;
  if (
    httpStatus === 400 ||
    body?.code === 10001 ||
    (message && /已签到|已经签到|already checked|already signed/i.test(message))
  ) {
    return {
      ok: true,
      claimed: false,
      alreadyCheckedIn: true,
      message: message ?? "今天已签到",
    };
  }
  if (httpStatus < 200 || httpStatus >= 300 || body?.code !== 0) {
    return {
      ok: false,
      error: message || `领取失败（HTTP ${httpStatus}）`,
    };
  }
  const data =
    body.data && typeof body.data === "object" && !Array.isArray(body.data)
      ? (body.data as Record<string, unknown>)
      : (body as Record<string, unknown>);
  const optionalNumber = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : value == null ? undefined : Number(value) || undefined;
  return {
    ok: true,
    claimed: true,
    credit: optionalNumber(data.credit) ?? 0,
    dailyCredit: optionalNumber(data.daily_credit),
    bonusCredit: optionalNumber(data.bonus_credit),
    streakDays: optionalNumber(data.streak_days),
    cumulativeDays: optionalNumber(data.cumulative_days),
    message,
  };
}
