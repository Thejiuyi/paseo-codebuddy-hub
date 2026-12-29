import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type PaseoApi = PluginHandlerContext["paseo"];
import type {
  AccountInfo,
  LoginCancelResult,
  LoginPhase,
  LoginRegion,
  LoginStartResult,
  LoginStatusResult,
  SwitchResult,
} from "../shared/accounts.ts";
import { saveLoggedInAccount } from "./accounts.ts";

const CN_DEFAULT_BASE = "https://copilot.tencent.com";
const CN_FALLBACK_DOMAIN = "www.codebuddy.cn";
const INTL_DEFAULT_BASE = "https://www.codebuddy.ai";
const INTL_FALLBACK_DOMAIN = "www.codebuddy.ai";
const IOA_DEFAULT_BASE = "https://copilot.tencent.com";
const IOA_FALLBACK_DOMAIN = "tencent.sso.copilot.tencent.com";
const PREFIX_PATH = "/plugin";
const PLATFORM = "CLI";
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;
const TERMINAL_SESSION_TTL_MS = 10 * 60 * 1_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 3;
const LOGIN_TOKEN_PENDING_CODE = 11217;
const LOGIN_ACCOUNT_PENDING_CODE = 12151;
const LICENSE_ERROR_CODES = new Set([12005, 11212, 11216]);
const NON_PERSONAL_TYPES = new Set(["ultimate", "exclusive"]);
const CN_SAAS_CORE_API_TRUSTED_ORIGINS = [
  "https://www.workbuddy.cn",
  "https://copilot.tencent.com",
  "https://wb.tencentbuddy.com",
];

interface JsonEnvelope {
  code?: unknown;
  msg?: unknown;
  data?: unknown;
}

interface HttpJsonResult {
  status: number;
  ok: boolean;
  envelope: JsonEnvelope | null;
}

interface LoginSession {
  sessionId: string;
  region: LoginRegion;
  switchAfterLogin: boolean;
  enterpriseEndpoint: string | null;
  phase: LoginPhase;
  authUrl: string | null;
  expiresAt: number;
  message: string;
  error: string | null;
  account: AccountInfo | null;
  switched: boolean;
  switchResult: SwitchResult | null;
  abortController: AbortController;
  latestPaseo: PaseoApi | null;
  updatedAt: number;
}

class LoginCanceledError extends Error {
  constructor() {
    super("Canceled");
    this.name = "LoginCanceledError";
  }
}

class LoginTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginTimeoutError";
  }
}

const sessions = new Map<string, LoginSession>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTerminalPhase(phase: LoginPhase): boolean {
  return phase === "succeeded" || phase === "failed" || phase === "canceled" || phase === "expired";
}

function normalizeEnterpriseEndpoint(raw?: string): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) {
    throw new Error("请输入企业域名或服务地址");
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error("企业域名格式无效，请输入有效的 HTTP 或 HTTPS 地址");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("企业域名仅支持 HTTP 或 HTTPS 协议");
  }
  if (!parsed.hostname) {
    throw new Error("企业域名格式无效，缺少主机名");
  }
  const pathname = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

function resolveLoginEndpoint(input: {
  region: LoginRegion;
  enterpriseEndpoint?: string;
}): { base: string; fallbackDomain: string; enterpriseEndpoint: string | null } {
  if (input.region === "cn") {
    const base = (process.env.CODEBUDDY_LOGIN_CN_BASE?.trim() || CN_DEFAULT_BASE).replace(/\/+$/, "");
    return { base, fallbackDomain: CN_FALLBACK_DOMAIN, enterpriseEndpoint: null };
  }
  if (input.region === "intl") {
    const base = (process.env.CODEBUDDY_LOGIN_INTL_BASE?.trim() || INTL_DEFAULT_BASE).replace(/\/+$/, "");
    return { base, fallbackDomain: INTL_FALLBACK_DOMAIN, enterpriseEndpoint: null };
  }
  if (input.region === "ioa") {
    const base = (process.env.CODEBUDDY_LOGIN_IOA_BASE?.trim() || IOA_DEFAULT_BASE).replace(/\/+$/, "");
    return { base, fallbackDomain: IOA_FALLBACK_DOMAIN, enterpriseEndpoint: null };
  }
  const enterpriseEndpoint = normalizeEnterpriseEndpoint(input.enterpriseEndpoint);
  const fallbackDomain = new URL(enterpriseEndpoint).host;
  return { base: enterpriseEndpoint, fallbackDomain, enterpriseEndpoint };
}

function parsePositiveIntEnv(name: string, fallback: number, min: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.floor(parsed);
}

function pollIntervalMs(): number {
  return parsePositiveIntEnv("CODEBUDDY_LOGIN_POLL_INTERVAL_MS", DEFAULT_POLL_INTERVAL_MS, 20);
}

function loginTimeoutMs(): number {
  return parsePositiveIntEnv("CODEBUDDY_LOGIN_TIMEOUT_MS", DEFAULT_LOGIN_TIMEOUT_MS, 100);
}

function isIpHostname(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, "");
  if (clean.includes(":")) return true;
  const parts = clean.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    return num >= 0 && num <= 255;
  });
}

function isTrustedHostname(hostname: string, trustedOrigins: readonly string[]): boolean {
  const lower = hostname.toLowerCase();
  for (const origin of trustedOrigins) {
    try {
      const trustedHost = new URL(origin).hostname.toLowerCase();
      if (lower === trustedHost || lower.endsWith(`.${trustedHost}`)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function validateAndAlignAuthUrl(rawAuthUrl: string, apiBase: string, region: LoginRegion): string {
  let parsed: URL;
  try {
    parsed = new URL(rawAuthUrl);
  } catch {
    throw new Error("服务器返回了无效的登录链接");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("服务器返回了不支持的登录链接协议");
  }
  if (region === "cn" || region === "ioa") {
    try {
      const apiUrl = new URL(apiBase);
      const apiOrigin = apiUrl.origin;
      if (
        CN_SAAS_CORE_API_TRUSTED_ORIGINS.includes(apiOrigin) &&
        !isIpHostname(apiUrl.hostname) &&
        isTrustedHostname(parsed.hostname, CN_SAAS_CORE_API_TRUSTED_ORIGINS) &&
        parsed.host !== apiUrl.host
      ) {
        parsed.protocol = apiUrl.protocol;
        parsed.host = apiUrl.host;
      }
    } catch {
      // Keep validated original URL if origin alignment cannot run.
    }
  }
  if (region === "ioa") {
    parsed.searchParams.set("ioa", "1");
  }
  return parsed.toString();
}

function unauthHeaders(domain: string): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "CodeBuddy/CLI",
    "X-Domain": domain,
    "X-No-Authorization": "true",
    "X-No-User-Id": "true",
    "X-No-Enterprise-Id": "true",
    "X-No-Department-Info": "true",
    "X-No-Tenant-Id": "true",
  };
}

function authAccountHeaders(accessToken: string, domain: string): Record<string, string> {
  return {
    Accept: "application/json",
    "User-Agent": "CodeBuddy/CLI",
    Authorization: `Bearer ${accessToken}`,
    "X-Domain": domain,
    "X-No-User-Id": "true",
    "X-No-Enterprise-Id": "true",
    "X-No-Department-Info": "true",
    "X-No-Tenant-Id": "true",
  };
}

function readCode(envelope: JsonEnvelope | null): number | null {
  return envelope && typeof envelope.code === "number" ? envelope.code : null;
}

function readMsg(envelope: JsonEnvelope | null): string {
  return envelope && typeof envelope.msg === "string" ? envelope.msg.trim() : "";
}

function formatLicenseError(code: number, msg: string): string {
  const detail = msg ? `：${msg}` : "";
  if (code === 12005) return `账号席位已达上限（${code}）${detail}`;
  if (code === 11212) return `账号授权已过期（${code}）${detail}`;
  if (code === 11216) return `账号试用已过期（${code}）${detail}`;
  return `授权校验失败（${code}）${detail}`;
}

function formatNetworkError(region: LoginRegion, error: unknown, host?: string): string {
  const targetHost = host || (region === "intl" ? "www.codebuddy.ai" : region === "ioa" ? "copilot.tencent.com" : "");
  if (error instanceof LoginTimeoutError) {
    if (region === "intl") {
      return "请求国际版登录服务（www.codebuddy.ai）超时，请检查网络连接或代理设置";
    }
    if (region === "ioa") {
      return `请求 iOA 登录服务（${targetHost}）超时，请确认已接入腾讯内网或 iOA 环境`;
    }
    if (region === "enterprise") {
      return `请求企业登录服务（${targetHost || "自定义域名"}）超时，请检查企业域名、VPN 或网络设置`;
    }
    return "请求国内版登录服务超时，请检查网络连接";
  }
  const detail = error instanceof Error ? error.message : String(error);
  const lower = detail.toLowerCase();
  if (region === "intl") {
    if (lower.includes("tls") || lower.includes("socket") || lower.includes("econnreset")) {
      return "无法建立到国际版登录服务（www.codebuddy.ai）的安全连接，请检查代理或防火墙设置";
    }
    return "无法连接到国际版登录服务（www.codebuddy.ai），请检查网络连接或代理设置";
  }
  if (region === "ioa") {
    return `无法连接到 iOA 登录服务（${targetHost}），请确认已连接腾讯内网或 iOA 环境`;
  }
  if (region === "enterprise") {
    if (lower.includes("tls") || lower.includes("cert") || lower.includes("socket") || lower.includes("econnreset")) {
      return `无法建立到企业登录服务（${targetHost || "自定义域名"}）的安全连接，请检查 TLS 证书、VPN 或代理设置`;
    }
    return `无法连接到企业登录服务（${targetHost || "自定义域名"}），请检查企业域名拼写、VPN 或网络设置`;
  }
  return "无法连接到国内版登录服务，请检查网络连接";
}

async function fetchJsonWithTimeout(
  url: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string },
  outerSignal?: AbortSignal,
): Promise<HttpJsonResult> {
  if (outerSignal?.aborted) {
    throw new LoginCanceledError();
  }
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: controller.signal,
    });
    const text = await response.text();
    let envelope: JsonEnvelope | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) envelope = parsed;
    } catch {
      envelope = null;
    }
    return { status: response.status, ok: response.ok, envelope };
  } catch (error) {
    if (outerSignal?.aborted) {
      throw new LoginCanceledError();
    }
    if (timedOut) {
      throw new LoginTimeoutError("Request timed out");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    if (outerSignal) {
      outerSignal.removeEventListener("abort", onOuterAbort);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new LoginCanceledError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LoginCanceledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function calculateExpiresAt(auth: Record<string, unknown>): void {
  const now = Date.now();
  auth.lastRefreshTime = now;
  const expiresIn = auth.expiresIn;
  if (!auth.expiresAt && typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0) {
    auth.expiresAt = now + Math.round(expiresIn * 1000);
  }
  const refreshExpiresIn = auth.refreshExpiresIn;
  if (
    !auth.refreshExpiresAt &&
    typeof refreshExpiresIn === "number" &&
    Number.isFinite(refreshExpiresIn) &&
    refreshExpiresIn > 0
  ) {
    auth.refreshExpiresAt = now + Math.round(refreshExpiresIn * 1000);
  }
}

function normalizeAccountAvatar(account: Record<string, unknown>): Record<string, unknown> {
  const primary = typeof account.avatarUrl === "string" ? account.avatarUrl.trim() : "";
  const snake = typeof account.avatar_url === "string" ? account.avatar_url.trim() : "";
  const avatarUrl = primary || snake;
  if (avatarUrl) {
    return { ...account, avatarUrl };
  }
  const copy = { ...account };
  delete copy.avatarUrl;
  return copy;
}

function isPersonalEditionAccount(account: Record<string, unknown>): boolean {
  const enterpriseId =
    typeof account.enterpriseId === "string" ? account.enterpriseId.trim() : "";
  if (enterpriseId) return false;
  const type = typeof account.type === "string" ? account.type.trim().toLowerCase() : "";
  return !(type && NON_PERSONAL_TYPES.has(type));
}

function mergeAccountFromSnapshot(
  loginAccount: Record<string, unknown>,
  candidates: Array<Record<string, unknown>>,
): Record<string, unknown> {
  const uid = typeof loginAccount.uid === "string" ? loginAccount.uid : "";
  const sameUid = candidates.filter((entry) => entry.uid === uid);
  const type = typeof loginAccount.type === "string" ? loginAccount.type.trim().toLowerCase() : "";
  const enterpriseId =
    typeof loginAccount.enterpriseId === "string" ? loginAccount.enterpriseId.trim() : "";
  const exact = sameUid.filter((entry) => {
    const entryType = typeof entry.type === "string" ? entry.type.trim().toLowerCase() : "";
    const entryEnt = typeof entry.enterpriseId === "string" ? entry.enterpriseId.trim() : "";
    return entryType === type && entryEnt === enterpriseId;
  });
  const byEnterprise = enterpriseId
    ? sameUid.filter((entry) => {
        const entryEnt = typeof entry.enterpriseId === "string" ? entry.enterpriseId.trim() : "";
        return entryEnt === enterpriseId;
      })
    : [];
  const personal = isPersonalEditionAccount(loginAccount);
  const byLastLogin = enterpriseId
    ? []
    : sameUid.filter(
        (entry) => entry.lastLogin === true && isPersonalEditionAccount(entry) === personal,
      );
  const matched =
    exact.length === 1
      ? exact[0]
      : byEnterprise.length === 1
        ? byEnterprise[0]
        : byLastLogin.length === 1
          ? byLastLogin[0]
          : undefined;

  if (!matched) {
    return normalizeAccountAvatar(loginAccount);
  }
  const sessionAvatar = normalizeAccountAvatar(loginAccount).avatarUrl;
  const snapshotAvatar = normalizeAccountAvatar(matched).avatarUrl;
  const merged: Record<string, unknown> = {
    ...loginAccount,
    ...matched,
    uid: loginAccount.uid,
    type: loginAccount.type ?? matched.type,
    enterpriseId: loginAccount.enterpriseId ?? matched.enterpriseId,
  };
  if (typeof snapshotAvatar === "string" && snapshotAvatar) {
    merged.avatarUrl = snapshotAvatar;
  } else if (typeof sessionAvatar === "string" && sessionAvatar) {
    merged.avatarUrl = sessionAvatar;
  }
  return merged;
}

function pruneSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (isTerminalPhase(session.phase) && now - session.updatedAt > TERMINAL_SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
}

function cancelActiveSessions(): void {
  const now = Date.now();
  for (const session of sessions.values()) {
    if (session.phase === "waiting_browser" || session.phase === "fetching_account") {
      session.phase = "canceled";
      session.message = "已取消登录";
      session.error = null;
      session.updatedAt = now;
      session.abortController.abort();
    }
  }
}

function toStatusResult(session: LoginSession): LoginStatusResult {
  return {
    ok: session.phase !== "failed" && session.phase !== "expired",
    sessionId: session.sessionId,
    region: session.region,
    phase: session.phase,
    authUrl: session.authUrl,
    expiresAt: session.expiresAt,
    message: session.message,
    error: session.error,
    account: session.account,
    switched: session.switched,
    switchResult: session.switchResult,
  };
}

function markFailed(session: LoginSession, message: string, error: string): void {
  if (session.phase === "canceled") return;
  session.phase = "failed";
  session.message = message;
  session.error = error;
  session.updatedAt = Date.now();
}

function markExpired(session: LoginSession): void {
  if (session.phase === "canceled") return;
  session.phase = "expired";
  session.message = "登录已超时";
  session.error = "等待浏览器登录超时，请重新发起登录";
  session.updatedAt = Date.now();
}

async function pollForToken(
  session: LoginSession,
  base: string,
  domain: string,
  oauthState: string,
  intervalMs: number,
): Promise<Record<string, unknown> | null> {
  const signal = session.abortController.signal;
  const tokenUrl = `${base}/v2${PREFIX_PATH}/auth/token?state=${encodeURIComponent(oauthState)}`;
  let consecutiveErrors = 0;

  while (Date.now() < session.expiresAt) {
    const remaining = session.expiresAt - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining), signal);
    if (signal.aborted) throw new LoginCanceledError();

    let result: HttpJsonResult;
    try {
      result = await fetchJsonWithTimeout(
        tokenUrl,
        { method: "GET", headers: unauthHeaders(domain) },
        signal,
      );
      consecutiveErrors = 0;
    } catch (error) {
      if (error instanceof LoginCanceledError || signal.aborted) throw new LoginCanceledError();
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        markFailed(session, "轮询登录状态失败", formatNetworkError(session.region, error, domain));
        return null;
      }
      continue;
    }

    const code = readCode(result.envelope);
    if (code !== null && LICENSE_ERROR_CODES.has(code)) {
      markFailed(session, "授权校验失败", formatLicenseError(code, readMsg(result.envelope)));
      return null;
    }

    const data = result.envelope?.data;
    if (isRecord(data) && typeof data.accessToken === "string" && data.accessToken.length > 0) {
      return { ...data };
    }

    if (code === LOGIN_TOKEN_PENDING_CODE) {
      continue;
    }

    if (result.status >= 500) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        markFailed(
          session,
          "登录服务暂时不可用",
          readMsg(result.envelope) || `登录服务返回错误（HTTP ${result.status}）`,
        );
        return null;
      }
      continue;
    }

    markFailed(
      session,
      "获取登录令牌失败",
      readMsg(result.envelope) || `获取登录令牌失败（HTTP ${result.status}）`,
    );
    return null;
  }

  markExpired(session);
  return null;
}

async function pollForAccount(
  session: LoginSession,
  base: string,
  oauthState: string,
  accessToken: string,
  domain: string,
  intervalMs: number,
): Promise<Record<string, unknown> | null> {
  const signal = session.abortController.signal;
  const accountUrl = `${base}/v2${PREFIX_PATH}/login/account?state=${encodeURIComponent(oauthState)}`;
  let consecutiveErrors = 0;
  let authRetries = 0;

  while (Date.now() < session.expiresAt) {
    const remaining = session.expiresAt - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining), signal);
    if (signal.aborted) throw new LoginCanceledError();

    let result: HttpJsonResult;
    try {
      result = await fetchJsonWithTimeout(
        accountUrl,
        { method: "GET", headers: authAccountHeaders(accessToken, domain) },
        signal,
      );
      consecutiveErrors = 0;
    } catch (error) {
      if (error instanceof LoginCanceledError || signal.aborted) throw new LoginCanceledError();
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        markFailed(session, "获取账号信息失败", formatNetworkError(session.region, error, domain));
        return null;
      }
      continue;
    }

    const code = readCode(result.envelope);
    if (code !== null && LICENSE_ERROR_CODES.has(code)) {
      markFailed(session, "授权校验失败", formatLicenseError(code, readMsg(result.envelope)));
      return null;
    }

    const data = result.envelope?.data;
    if (isRecord(data) && (typeof data.uid === "string" || typeof data.nickname === "string")) {
      return normalizeAccountAvatar(data);
    }

    if (code === LOGIN_ACCOUNT_PENDING_CODE) {
      continue;
    }

    if ((result.status === 401 || result.status === 403) && authRetries < 1) {
      authRetries += 1;
      continue;
    }

    if (result.status >= 500) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        markFailed(
          session,
          "获取账号信息失败",
          readMsg(result.envelope) || `账号服务返回错误（HTTP ${result.status}）`,
        );
        return null;
      }
      continue;
    }

    markFailed(
      session,
      "获取账号信息失败",
      readMsg(result.envelope) || `获取账号信息失败（HTTP ${result.status}）`,
    );
    return null;
  }

  markExpired(session);
  return null;
}

async function fetchAccountsSnapshot(
  base: string,
  accessToken: string,
  domain: string,
  signal: AbortSignal,
): Promise<Array<Record<string, unknown>>> {
  const url = `${base}/v2${PREFIX_PATH}/accounts`;
  try {
    const result = await fetchJsonWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "CodeBuddy/CLI",
          Authorization: `Bearer ${accessToken}`,
          "X-Domain": domain,
        },
      },
      signal,
    );
    const data = result.envelope?.data;
    const rawAccounts = isRecord(data) && Array.isArray(data.accounts) ? data.accounts : [];
    const list: Array<Record<string, unknown>> = [];
    for (const item of rawAccounts) {
      if (!isRecord(item)) continue;
      if (item.pluginEnabled === false) continue;
      list.push(normalizeAccountAvatar(item));
    }
    return list;
  } catch (error) {
    if (error instanceof LoginCanceledError || signal.aborted) {
      throw new LoginCanceledError();
    }
    return [];
  }
}

async function runLoginFlow(
  session: LoginSession,
  params: { base: string; fallbackDomain: string; host: string; oauthState: string; intervalMs: number },
): Promise<void> {
  const signal = session.abortController.signal;
  try {
    const auth = await pollForToken(
      session,
      params.base,
      params.host,
      params.oauthState,
      params.intervalMs,
    );
    if (!auth) return;

    const accessToken = typeof auth.accessToken === "string" ? auth.accessToken : "";
    const resolvedDomain =
      (typeof auth.domain === "string" && auth.domain.trim()) || params.fallbackDomain;
    auth.domain = resolvedDomain;
    calculateExpiresAt(auth);

    if (signal.aborted) return;
    session.phase = "fetching_account";
    session.message = "已收到授权，正在获取账号信息…";
    session.updatedAt = Date.now();

    const loginAccount = await pollForAccount(
      session,
      params.base,
      params.oauthState,
      accessToken,
      resolvedDomain,
      params.intervalMs,
    );
    if (!loginAccount) return;

    const snapshotAccounts = await fetchAccountsSnapshot(
      params.base,
      accessToken,
      resolvedDomain,
      signal,
    );
    const mergedAccount = mergeAccountFromSnapshot(loginAccount, snapshotAccounts);
    if (typeof mergedAccount.uid !== "string" || !mergedAccount.uid.trim()) {
      markFailed(session, "获取账号信息失败", "登录返回的账号信息缺少 uid");
      return;
    }

    if (signal.aborted) return;
    session.phase = "saving";
    session.message = "正在保存账号信息…";
    session.updatedAt = Date.now();

    const saved = await saveLoggedInAccount(
      {
        account: mergedAccount,
        auth,
        accounts: snapshotAccounts.length > 0 ? snapshotAccounts : [mergedAccount],
      },
      {
        switchNow: session.switchAfterLogin,
        paseo: session.latestPaseo,
        enterpriseEndpoint: session.enterpriseEndpoint,
      },
    );

    session.account = saved.account;
    session.switched = saved.switched;
    session.switchResult = saved.switchResult;
    session.phase = "succeeded";
    session.message =
      saved.switchResult?.message ?? `已登录并保存账号 ${saved.account.nickname}`;
    session.error = saved.switchResult?.error ?? null;
    session.updatedAt = Date.now();
  } catch (error) {
    if (error instanceof LoginCanceledError || signal.aborted) {
      if (session.phase !== "canceled") {
        session.phase = "canceled";
        session.message = "已取消登录";
        session.error = null;
        session.updatedAt = Date.now();
      }
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[codebuddy-login] login flow failed for region=${session.region}: ${msg}`);
    markFailed(session, "登录失败", msg);
  }
}

export async function startAccountLogin(
  input: { region: LoginRegion; switchAfterLogin: boolean; enterpriseEndpoint?: string },
  paseo: PaseoApi | null,
): Promise<LoginStartResult> {
  pruneSessions();
  cancelActiveSessions();

  let base: string;
  let fallbackDomain: string;
  let enterpriseEndpoint: string | null;
  try {
    const resolved = resolveLoginEndpoint(input);
    base = resolved.base;
    fallbackDomain = resolved.fallbackDomain;
    enterpriseEndpoint = resolved.enterpriseEndpoint;
  } catch (error) {
    return {
      ok: false,
      sessionId: null,
      region: input.region,
      authUrl: null,
      expiresAt: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let host: string;
  try {
    host = new URL(base).host;
  } catch {
    return {
      ok: false,
      sessionId: null,
      region: input.region,
      authUrl: null,
      expiresAt: null,
      error: "登录服务地址配置无效",
    };
  }

  let result: HttpJsonResult;
  try {
    result = await fetchJsonWithTimeout(`${base}/v2${PREFIX_PATH}/auth/state?platform=${PLATFORM}`, {
      method: "POST",
      headers: unauthHeaders(host),
      body: "{}",
    });
  } catch (error) {
    console.error(`[codebuddy-login] auth/state request failed for region=${input.region}`);
    return {
      ok: false,
      sessionId: null,
      region: input.region,
      authUrl: null,
      expiresAt: null,
      error: formatNetworkError(input.region, error, host),
    };
  }

  const code = readCode(result.envelope);
  if (code !== null && LICENSE_ERROR_CODES.has(code)) {
    return {
      ok: false,
      sessionId: null,
      region: input.region,
      authUrl: null,
      expiresAt: null,
      error: formatLicenseError(code, readMsg(result.envelope)),
    };
  }

  const data = result.envelope?.data;
  const oauthState = isRecord(data) && typeof data.state === "string" ? data.state.trim() : "";
  const rawAuthUrl = isRecord(data) && typeof data.authUrl === "string" ? data.authUrl.trim() : "";
  if (!result.ok || !oauthState || !rawAuthUrl) {
    return {
      ok: false,
      sessionId: null,
      region: input.region,
      authUrl: null,
      expiresAt: null,
      error: readMsg(result.envelope) || `获取登录链接失败（HTTP ${result.status}）`,
    };
  }

  let authUrl: string;
  try {
    authUrl = validateAndAlignAuthUrl(rawAuthUrl, base, input.region);
  } catch (error) {
    return {
      ok: false,
      sessionId: null,
      region: input.region,
      authUrl: null,
      expiresAt: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const now = Date.now();
  const session: LoginSession = {
    sessionId: randomUUID(),
    region: input.region,
    switchAfterLogin: input.switchAfterLogin,
    enterpriseEndpoint,
    phase: "waiting_browser",
    authUrl,
    expiresAt: now + loginTimeoutMs(),
    message: "请在浏览器中完成登录授权",
    error: null,
    account: null,
    switched: false,
    switchResult: null,
    abortController: new AbortController(),
    latestPaseo: paseo,
    updatedAt: now,
  };
  sessions.set(session.sessionId, session);

  void runLoginFlow(session, {
    base,
    fallbackDomain,
    host,
    oauthState,
    intervalMs: pollIntervalMs(),
  });

  return {
    ok: true,
    sessionId: session.sessionId,
    region: session.region,
    authUrl: session.authUrl,
    expiresAt: session.expiresAt,
    error: null,
  };
}

export function getAccountLoginStatus(
  sessionId: string,
  paseo?: PaseoApi | null,
): LoginStatusResult {
  pruneSessions();
  const session = sessions.get(sessionId);
  if (!session) {
    return {
      ok: false,
      sessionId,
      region: "cn",
      phase: "failed",
      authUrl: null,
      expiresAt: null,
      message: "登录会话不存在或已过期",
      error: "登录会话不存在或已过期，请重新发起登录",
      account: null,
      switched: false,
      switchResult: null,
    };
  }
  if (paseo && !isTerminalPhase(session.phase)) {
    session.latestPaseo = paseo;
  }
  return toStatusResult(session);
}

export function cancelAccountLogin(sessionId: string): LoginCancelResult {
  const session = sessions.get(sessionId);
  if (!session) {
    return { ok: true, canceled: false, message: "登录会话不存在或已结束" };
  }
  if (isTerminalPhase(session.phase)) {
    return {
      ok: true,
      canceled: session.phase === "canceled",
      message: "登录流程已结束",
    };
  }
  if (session.phase === "saving") {
    return {
      ok: false,
      canceled: false,
      message: "正在保存账号信息，请稍候",
    };
  }
  session.phase = "canceled";
  session.message = "已取消登录";
  session.error = null;
  session.updatedAt = Date.now();
  session.abortController.abort();
  return { ok: true, canceled: true, message: "已取消登录" };
}

export function stopAllLoginSessions(): void {
  const now = Date.now();
  for (const session of sessions.values()) {
    if (session.phase === "waiting_browser" || session.phase === "fetching_account") {
      session.phase = "canceled";
      session.message = "插件已重载，登录已取消";
      session.error = null;
      session.updatedAt = now;
      session.abortController.abort();
    }
  }
  sessions.clear();
}
