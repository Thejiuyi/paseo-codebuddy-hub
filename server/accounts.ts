import { createHash } from "node:crypto";
import { promises as fs, watch, type FSWatcher } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type {
  PluginHandlerContext,
  PluginSessionOpenRequest,
  PluginTurnOutcome,
} from "@getpaseo/plugin/server";

type PaseoApi = PluginHandlerContext["paseo"];
import type {
  AccountInfo,
  AccountsState,
  AgentReloadResult,
  Region,
  SwitchResult,
  UnshadowProviderResult,
} from "../shared/accounts.ts";

const AUTH_FILE_NAME = "Tencent-Cloud.coding-copilot.info";
const AUTH_FILE_PREFIX = "Tencent-Cloud.coding-copilot";
const DEFAULT_PROVIDER_ID = "codebuddy-code";
const ENV_CACHE_FILE = `entry_${createHash("md5").update("CodeBuddy-Environment-Cache").digest("hex")}.info`;
const PRODUCT_CACHE_BASE_FILE = `entry_${createHash("md5").update("CodeBuddy-Product-Cache").digest("hex")}.info`;
const MAX_PRODUCT_CACHE_BYTES = 2 * 1024 * 1024;

interface AuthJson {
  account?: { uid?: string; nickname?: string; domain?: string };
  auth?: {
    accessToken?: string;
    refreshToken?: string;
    domain?: string;
    expiresAt?: number;
    refreshExpiresAt?: number;
    refreshExpiresIn?: number;
    lastRefreshTime?: number;
  };
}

export type CodeBuddyInternetEnvironment =
  | "internal"
  | "external"
  | "iOA"
  | "cloudhosted"
  | "selfhosted";

const IOA_DOMAINS = [
  "tencent.sso.copilot.tencent.com",
  "tencent.sso.copilot-staging.tencent.com",
  "tencent.sso.codebuddy.cn",
  "tencent.staging-sso.codebuddy.cn",
] as const;

const INTERNAL_DOMAINS = [
  "copilot.tencent.com",
  "staging-copilot.tencent.com",
  "www.codebuddy.cn",
  "staging.codebuddy.cn",
  "www.workbuddy.cn",
  "staging.workbuddy.cn",
  "test*.workbuddy.cn",
  "test*.codebuddy.cn",
] as const;

const EXTERNAL_DOMAINS = [
  "www.codebuddy.ai",
  "staging-codebuddy.tencent.com",
  "www.workbuddy.ai",
] as const;

const CLOUD_HOSTED_DOMAINS = [
  "*.sso.copilot.tencent.com",
  "*.sso.copilot-staging.tencent.com",
  "*.copilot.qq.com",
  "*.copilot-staging.qq.com",
  "*.sso.codebuddy.cn",
  "*.staging-sso.codebuddy.cn",
] as const;

interface CcAccountEntry {
  uid?: string;
  domain?: string;
  nickname?: string;
  refresh_expires_at?: number | null;
  raw?: string | Record<string, unknown>;
  authenticated_at?: number | null;
  enterprise_endpoint?: string | null;
  [key: string]: unknown;
}

interface CcAccountsFile {
  version?: number;
  accounts?: Record<string, CcAccountEntry>;
  [key: string]: unknown;
}

interface CurrentAuth {
  filePath: string;
  rawText: string;
  json: AuthJson;
  uid: string;
  domain: string;
  nickname: string;
  key: string;
  refreshExpiresAt: number | null;
  authenticatedAt: number | null;
}

const AUTH_RECOVERY_COOLDOWN_MS = 15_000;
const AUTH_FAILURE_MESSAGE_PATTERN =
  /(?:\b401\b.*(?:auth|unauthori|login|token|credential))|(?:(?:auth|unauthori|login|token|credential).*\b401\b)|authentication\s+required|please\s+use\s+\/login|statusCode["']?\s*[:=]\s*401|\bHTTP\s+401\b/i;

/** Paseo hands the plugin's Paseo API to RPC handlers and hooks; keep the latest for the watcher. */
let latestPaseo: PaseoApi | null = null;
let pendingExternalRefresh = false;
let pendingReload = new Set<string>();
let operationChain: Promise<unknown> = Promise.resolve();
let lastSeenIdentity: string | null | undefined;
let internalAuthWriteDepth = 0;
const authRecoveryAttempts = new Map<string, { fingerprint: string; at: number }>();

function hashSecret(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  return createHash("sha256").update(trimmed).digest("hex").slice(0, 16);
}

function authIdentityOf(current: CurrentAuth | null): string | null {
  if (!current) return null;
  const refreshHash = hashSecret(current.json.auth?.refreshToken);
  if (refreshHash) return `${current.key}#r:${refreshHash}`;
  return `${current.key}#a:${hashSecret(current.json.auth?.accessToken)}`;
}

function authIdentityRev(current: CurrentAuth | null): string | null {
  const identity = authIdentityOf(current);
  if (!identity) return null;
  return createHash("sha256").update(identity).digest("hex").slice(0, 12);
}

function authRecoveryFingerprint(
  current: CurrentAuth | null,
  enterpriseEndpoint?: string | null,
): string {
  if (!current) return "signed-out";
  return [
    current.key,
    `r:${hashSecret(current.json.auth?.refreshToken)}`,
    `a:${hashSecret(current.json.auth?.accessToken)}`,
    `e:${hashSecret(enterpriseEndpoint ?? undefined)}`,
  ].join("|");
}

/** @internal Resets in-memory auth sync state for isolated tests. */
export function __resetAuthSyncStateForTests(): void {
  latestPaseo = null;
  pendingExternalRefresh = false;
  pendingReload.clear();
  operationChain = Promise.resolve();
  lastSeenIdentity = undefined;
  internalAuthWriteDepth = 0;
  authRecoveryAttempts.clear();
}

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = operationChain.then(task, task);
  operationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function authDirectory(): string {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "CodeBuddyExtension", "Data", "Public", "auth");
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "CodeBuddyExtension",
      "Data",
      "Public",
      "auth",
    );
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(dataHome, "CodeBuddyExtension", "Data", "Public", "auth");
}

function primaryAuthPath(): string {
  const override = process.env.CODEBUDDY_AUTH_STORE?.trim();
  return override || path.join(authDirectory(), AUTH_FILE_NAME);
}

function ccSwitchAccountsPath(): string {
  const override = process.env.CODEBUDDY_CC_SWITCH_PATH?.trim();
  return override || path.join(os.homedir(), ".cc-switch", "codebuddy_accounts.json");
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(stripBom(text));
  } catch {
    return null;
  }
}

function parseAuthJson(value: string | Record<string, unknown> | undefined): AuthJson | null {
  if (!value) return null;
  if (typeof value === "string") {
    const parsed = parseJson(value);
    return parsed && typeof parsed === "object" ? (parsed as AuthJson) : null;
  }
  return value as AuthJson;
}

function toMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
}

function decodeJwtPayload(token: string | undefined): Record<string, unknown> | null {
  try {
    const segment = token?.split(".")[1];
    if (!segment) return null;
    const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function accountKey(uid: string, domain: string): string {
  return `${uid}@${domain}`;
}

function extractHostname(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    return new URL(withScheme).hostname.toLowerCase();
  } catch {
    return trimmed.toLowerCase().split("/")[0]?.split(":")[0] ?? trimmed.toLowerCase();
  }
}

function matchDomainPattern(patterns: readonly string[], hostname: string): boolean {
  if (!hostname) return false;
  const target = hostname.toLowerCase();
  for (const pattern of patterns) {
    const lower = pattern.toLowerCase();
    if (lower === target) return true;
    if (!lower.includes("*")) continue;
    const escaped = lower.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^.]*");
    if (new RegExp(`^${escaped}$`).test(target)) return true;
  }
  return false;
}

export function resolveEnterpriseEnv(endpointOrDomain: string): "cloudhosted" | "selfhosted" {
  const host = extractHostname(endpointOrDomain);
  if (
    host &&
    !matchDomainPattern(IOA_DOMAINS, host) &&
    matchDomainPattern(CLOUD_HOSTED_DOMAINS, host)
  ) {
    return "cloudhosted";
  }
  return "selfhosted";
}

export function resolveInternetEnvironment(
  domain: string,
  enterpriseEndpoint?: string | null,
): CodeBuddyInternetEnvironment | null {
  const host = extractHostname(domain);
  if (host) {
    if (matchDomainPattern(IOA_DOMAINS, host)) return "iOA";
    if (matchDomainPattern(INTERNAL_DOMAINS, host)) return "internal";
    if (matchDomainPattern(EXTERNAL_DOMAINS, host)) return "external";
    if (matchDomainPattern(CLOUD_HOSTED_DOMAINS, host)) return "cloudhosted";
  }
  if (enterpriseEndpoint && enterpriseEndpoint.trim()) {
    return resolveEnterpriseEnv(enterpriseEndpoint);
  }
  return null;
}

function regionOf(domain: string, enterpriseEndpoint?: string | null): Region {
  const env = resolveInternetEnvironment(domain, enterpriseEndpoint);
  if (env === "iOA") return "ioa";
  if (env === "internal") return "cn";
  if (env === "external") return "intl";
  if (env === "cloudhosted" || env === "selfhosted") return "enterprise";
  return "unknown";
}

export function regionEnvValue(region: Region): CodeBuddyInternetEnvironment | null {
  if (region === "cn") return "internal";
  if (region === "intl") return "external";
  if (region === "ioa") return "iOA";
  if (region === "enterprise") return "selfhosted";
  return null;
}

function settingsFilePaths(extraConfigDirs: string[] = []): string[] {
  const override = process.env.CODEBUDDY_SETTINGS_PATH?.trim();
  if (override) return [override];
  const dirs = new Set<string>();
  const envConfigDir = process.env.CODEBUDDY_CONFIG_DIR?.trim();
  if (envConfigDir) dirs.add(path.normalize(expandHome(envConfigDir)));
  dirs.add(path.normalize(defaultCodeBuddyConfigDir()));
  for (const dir of extraConfigDirs) {
    if (dir && dir.trim()) {
      dirs.add(path.normalize(expandHome(dir)));
    }
  }
  return [...dirs].map((dir) => path.join(dir, "settings.json"));
}

export async function readSavedEnterpriseEndpoint(
  extraConfigDirs: string[] = [],
): Promise<string | null> {
  for (const filePath of settingsFilePaths(extraConfigDirs)) {
    let rawText: string;
    try {
      rawText = await fs.readFile(filePath, "utf8");
    } catch {
      continue;
    }
    const parsed = parseJson(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const value = (parsed as Record<string, unknown>).enterpriseEndpoint;
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export async function writeEnterpriseEndpointToSettings(
  endpoint: string,
  extraConfigDirs: string[] = [],
): Promise<void> {
  const trimmed = endpoint.trim();
  if (!trimmed) return;
  for (const filePath of settingsFilePaths(extraConfigDirs)) {
    let existing: Record<string, unknown> = {};
    try {
      const rawText = await fs.readFile(filePath, "utf8");
      const parsed = parseJson(rawText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`无法解析 CodeBuddy 设置文件：${filePath}`);
      }
      existing = parsed as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw error;
      }
    }
    if (existing.enterpriseEndpoint === trimmed) continue;
    const updated = { ...existing, enterpriseEndpoint: trimmed };
    await writeFileAtomic(filePath, `${JSON.stringify(updated, null, 2)}\n`);
  }
}

export async function readCurrentRegionEnv(): Promise<CodeBuddyInternetEnvironment | null> {
  const current = await readCurrentAuth().catch(() => null);
  if (!current) return null;
  const ccEndpoint = await readCcSwitchEnterpriseEndpoint(current.key).catch(() => null);
  const savedEndpoint = ccEndpoint ?? (await readSavedEnterpriseEndpoint().catch(() => null));
  return resolveInternetEnvironment(current.domain, savedEndpoint);
}

function expandHome(dir: string): string {
  const trimmed = dir.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function defaultCodeBuddyConfigDir(): string {
  const envConfigDir = process.env.CODEBUDDY_CONFIG_DIR?.trim();
  return envConfigDir
    ? path.normalize(expandHome(envConfigDir))
    : path.join(os.homedir(), ".codebuddy");
}

function isProductCacheEntryContent(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("\"H4sI")) return false;
  try {
    const b64: unknown = JSON.parse(trimmed);
    if (typeof b64 !== "string") return false;
    const parsed: unknown = JSON.parse(gunzipSync(Buffer.from(b64, "base64")).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    return typeof obj.productName === "string" && typeof obj.endpoint === "string";
  } catch {
    return false;
  }
}

export async function clearCodeBuddyProductCache(extraConfigDirs: string[] = []): Promise<string[]> {
  const dirs = new Set<string>();
  dirs.add(path.normalize(defaultCodeBuddyConfigDir()));
  for (const dir of extraConfigDirs) {
    if (dir && dir.trim()) {
      dirs.add(path.normalize(expandHome(dir)));
    }
  }

  const removed: string[] = [];
  for (const dir of dirs) {
    const storageDir = path.join(dir, "local_storage");
    let entries: string[];
    try {
      entries = await fs.readdir(storageDir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.startsWith("entry_") || !name.endsWith(".info")) continue;
      const filePath = path.join(storageDir, name);
      let shouldRemove = name === ENV_CACHE_FILE || name === PRODUCT_CACHE_BASE_FILE;
      if (!shouldRemove) {
        try {
          const stat = await fs.stat(filePath);
          if (stat.isFile() && stat.size > 0 && stat.size <= MAX_PRODUCT_CACHE_BYTES) {
            const text = await fs.readFile(filePath, "utf8");
            shouldRemove = isProductCacheEntryContent(text);
          }
        } catch {
          continue;
        }
      }
      if (!shouldRemove) continue;
      try {
        await fs.rm(filePath, { force: true });
        removed.push(filePath);
      } catch (error) {
        console.error(`[codebuddy-accounts] failed to remove cache file ${filePath}`, error);
      }
    }
  }
  return removed;
}

function resolveAuthFilePath(): string {
  return primaryAuthPath();
}

async function resolveExistingAuthFilePath(): Promise<string> {
  const override = process.env.CODEBUDDY_AUTH_STORE?.trim();
  if (override) return override;
  const primary = primaryAuthPath();
  try {
    await fs.access(primary);
    return primary;
  } catch {
    // Fall back to another CodeBuddy info file, skipping timestamped backups.
  }
  try {
    const entries = await fs.readdir(authDirectory());
    const candidates = entries
      .filter(
        (name) =>
          name.startsWith(AUTH_FILE_PREFIX) &&
          name.endsWith(".info") &&
          !/\d{4}-\d{2}-\d{2}T/.test(name),
      )
      .sort((left, right) => Number(right === AUTH_FILE_NAME) - Number(left === AUTH_FILE_NAME));
    if (candidates[0]) return path.join(authDirectory(), candidates[0]);
  } catch {
    // Directory missing; the primary path is still the expected location.
  }
  return primary;
}

function parseCurrentAuthText(filePath: string, rawText: string): CurrentAuth | null {
  const parsed = parseJson(rawText);
  if (!parsed || typeof parsed !== "object") return null;
  const json = parsed as AuthJson;
  const uid = json.account?.uid;
  if (!uid) return null;
  const domain = json.auth?.domain ?? json.account?.domain ?? "";
  const nickname = json.account?.nickname?.trim() || uid;
  const claims = decodeJwtPayload(json.auth?.accessToken);
  const authTime = typeof claims?.auth_time === "number" ? claims.auth_time : null;
  return {
    filePath,
    rawText: stripBom(rawText),
    json,
    uid,
    domain,
    nickname,
    key: accountKey(uid, domain),
    refreshExpiresAt: toMs(json.auth?.refreshExpiresAt ?? json.auth?.expiresAt),
    authenticatedAt: toMs(authTime ?? claims?.iat),
  };
}

async function readCurrentAuth(): Promise<CurrentAuth | null> {
  const filePath = await resolveExistingAuthFilePath();
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
  return parseCurrentAuthText(filePath, rawText);
}

async function readCurrentAuthForWatcher(): Promise<
  { status: "ok"; current: CurrentAuth } | { status: "missing" } | { status: "transient" }
> {
  const filePath = await resolveExistingAuthFilePath();
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { status: "missing" };
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      return { status: "transient" };
    }
    return { status: "transient" };
  }
  const parsed = parseCurrentAuthText(filePath, rawText);
  if (!parsed) return { status: "transient" };
  return { status: "ok", current: parsed };
}

async function readCcSwitchEnterpriseEndpoint(key: string): Promise<string | null> {
  const file = await readCcSwitchFile().catch(() => null);
  const raw = file?.accounts?.[key]?.enterprise_endpoint;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

async function readCcSwitchFile(): Promise<CcAccountsFile> {
  const filePath = ccSwitchAccountsPath();
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { version: 1, accounts: {} };
    }
    throw error;
  }
  const parsed = parseJson(rawText);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`无法解析 cc-switch 账号文件：${filePath}`);
  }
  const file = parsed as CcAccountsFile;
  if (file.accounts && typeof file.accounts === "object") return file;
  return { ...file, accounts: {} };
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  try {
    await fs.rename(temporary, filePath);
  } catch {
    await fs.writeFile(filePath, content, "utf8");
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function writeCcSwitchFile(file: CcAccountsFile): Promise<void> {
  const { version, accounts, ...rest } = file;
  const ordered = {
    ...(version !== undefined ? { version } : {}),
    accounts: accounts ?? {},
    ...rest,
  };
  await writeFileAtomic(ccSwitchAccountsPath(), `${JSON.stringify(ordered, null, 2)}\n`);
}

function isCodeBuddyProviderConfig(id: string, config: unknown): boolean {
  if (/codebuddy/i.test(id)) return true;
  if (!config || typeof config !== "object") return false;
  const command = (config as { command?: unknown }).command;
  const text = Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : "";
  return /codebuddy/i.test(text);
}

interface CodeBuddyProvidersInfo {
  providerIds: string[];
  providerMap: Record<string, Record<string, unknown>>;
  configDirs: string[];
  providerShadowed: boolean;
  shadowedProviderExtends: string | null;
}

const DEFAULT_ACP_COMMAND = ["codebuddy", "--acp"];
const DEFAULT_ACP_LABEL = "Codebuddy Code";
const DEFAULT_ACP_DESCRIPTIONS = new Set([
  "Tencent Cloud's official intelligent coding tool",
  "Custom ACP provider",
]);

export function detectShadowedCodeBuddyProvider(rawProviders: Record<string, unknown>): {
  shadowed: boolean;
  extendsValue: string | null;
} {
  const entry = rawProviders[DEFAULT_PROVIDER_ID];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { shadowed: false, extendsValue: null };
  }
  const ext = (entry as Record<string, unknown>).extends;
  if (typeof ext === "string" && ext.trim()) {
    return { shadowed: true, extendsValue: ext.trim() };
  }
  return { shadowed: false, extendsValue: null };
}

export function buildUnshadowedProviderOverride(
  entry: Record<string, unknown>,
): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...entry };
  delete next.extends;
  if (
    Array.isArray(next.command) &&
    next.command.length === DEFAULT_ACP_COMMAND.length &&
    next.command.every((arg, index) => arg === DEFAULT_ACP_COMMAND[index])
  ) {
    delete next.command;
  }
  if (typeof next.label === "string" && next.label === DEFAULT_ACP_LABEL) {
    delete next.label;
  }
  if (typeof next.description === "string" && DEFAULT_ACP_DESCRIPTIONS.has(next.description)) {
    delete next.description;
  }
  return Object.keys(next).length > 0 ? next : null;
}

function readEnvStrings(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

async function readCodeBuddyProviders(paseo: PaseoApi): Promise<CodeBuddyProvidersInfo> {
  const providerIds = new Set<string>();
  const providerMap: Record<string, Record<string, unknown>> = {};
  const configDirs = new Set<string>();
  let providerShadowed = false;
  let shadowedProviderExtends: string | null = null;
  try {
    const { config } = await paseo.config.get();
    const rawProviders = ((config as { providers?: Record<string, unknown> }).providers ?? {}) as Record<
      string,
      unknown
    >;
    const shadow = detectShadowedCodeBuddyProvider(rawProviders);
    providerShadowed = shadow.shadowed;
    shadowedProviderExtends = shadow.extendsValue;
    for (const [id, providerConfig] of Object.entries(rawProviders)) {
      if (!isCodeBuddyProviderConfig(id, providerConfig)) continue;
      providerIds.add(id);
      if (providerConfig && typeof providerConfig === "object" && !Array.isArray(providerConfig)) {
        const record = providerConfig as Record<string, unknown>;
        providerMap[id] = record;
        const configDir = readEnvStrings(record.env).CODEBUDDY_CONFIG_DIR?.trim();
        if (configDir) configDirs.add(configDir);
      }
    }
  } catch (error) {
    console.error("[codebuddy-accounts] could not read provider config", error);
  }
  if (providerIds.size === 0) providerIds.add(DEFAULT_PROVIDER_ID);
  return {
    providerIds: [...providerIds],
    providerMap,
    configDirs: [...configDirs],
    providerShadowed,
    shadowedProviderExtends,
  };
}

export async function unshadowCodeBuddyProvider(paseo: PaseoApi): Promise<UnshadowProviderResult> {
  const { config } = await paseo.config.get();
  const rawProviders = ((config as { providers?: Record<string, unknown> }).providers ??
    {}) as Record<string, unknown>;
  const shadow = detectShadowedCodeBuddyProvider(rawProviders);
  if (!shadow.shadowed) {
    return {
      ok: true,
      changed: false,
      message: "CodeBuddy provider is not shadowed",
      error: null,
    };
  }
  const entry = rawProviders[DEFAULT_PROVIDER_ID] as Record<string, unknown>;
  const preserved = buildUnshadowedProviderOverride(entry);
  const rawMetaGenProviders = config.metadataGeneration?.providers;
  const metaGenProvidersToRestore =
    Array.isArray(rawMetaGenProviders) &&
    rawMetaGenProviders.some((item) => item?.provider === DEFAULT_PROVIDER_ID)
      ? rawMetaGenProviders
      : undefined;

  // daemon-config-store runs omitProvidersFromConfig after deepMerge, so remove and restore must be separate patches.
  await paseo.config.patch({
    removeProviders: [DEFAULT_PROVIDER_ID],
  } as Parameters<PaseoApi["config"]["patch"]>[0]);

  if (preserved !== null || metaGenProvidersToRestore !== undefined) {
    const restorePatch: Record<string, unknown> = {};
    if (preserved !== null) {
      restorePatch.providers = { [DEFAULT_PROVIDER_ID]: preserved };
    }
    if (metaGenProvidersToRestore !== undefined) {
      restorePatch.metadataGeneration = {
        providers: metaGenProvidersToRestore,
      };
    }
    await paseo.config.patch(restorePatch as Parameters<PaseoApi["config"]["patch"]>[0]);
  }

  if (typeof paseo.providers?.refresh === "function") {
    await paseo.providers.refresh({ providers: [DEFAULT_PROVIDER_ID] }).catch(() => undefined);
  }

  return {
    ok: true,
    changed: true,
    message: "Removed shadowed ACP override for codebuddy-code",
    error: null,
  };
}

async function syncProviderRegionEnv(
  paseo: PaseoApi,
  current: CurrentAuth | null,
  options?: { enterpriseEndpoint?: string | null },
): Promise<{
  providerIds: string[];
  targetEnv: CodeBuddyInternetEnvironment | null;
  patchedProviders: string[];
}> {
  const { providerIds, providerMap, configDirs } = await readCodeBuddyProviders(paseo);
  await clearCodeBuddyProductCache(configDirs);

  const savedEndpoint =
    options?.enterpriseEndpoint?.trim() ||
    (current ? await readCcSwitchEnterpriseEndpoint(current.key).catch(() => null) : null) ||
    (await readSavedEnterpriseEndpoint(configDirs).catch(() => null));
  const targetEnv = current ? resolveInternetEnvironment(current.domain, savedEndpoint) : null;
  const patchedProviders: string[] = [];

  if (current && (targetEnv === "cloudhosted" || targetEnv === "selfhosted")) {
    const endpointToWrite =
      options?.enterpriseEndpoint?.trim() ||
      (targetEnv === "cloudhosted" ? `https://${current.domain}` : savedEndpoint || `https://${current.domain}`);
    await writeEnterpriseEndpointToSettings(endpointToWrite, configDirs);
  }

  if (targetEnv && typeof paseo.config?.patch === "function") {
    const patchProviders: Record<string, { env: Record<string, string> }> = {};
    for (const id of providerIds) {
      const existingEnv = readEnvStrings(providerMap[id]?.env);
      if ((existingEnv.CODEBUDDY_BASE_URL ?? "").trim()) continue;
      if (existingEnv.CODEBUDDY_INTERNET_ENVIRONMENT !== targetEnv) {
        patchProviders[id] = {
          env: {
            ...existingEnv,
            CODEBUDDY_INTERNET_ENVIRONMENT: targetEnv,
          },
        };
      }
    }
    const idsToPatch = Object.keys(patchProviders);
    if (idsToPatch.length > 0) {
      try {
        await paseo.config.patch({ providers: patchProviders });
        patchedProviders.push(...idsToPatch);
      } catch (error) {
        console.error("[codebuddy-accounts] failed to patch provider region env", error);
      }
    }
  }

  return { providerIds, targetEnv, patchedProviders };
}

export function isCodeBuddyProviderName(provider: string | undefined): boolean {
  if (!provider) return false;
  const base = provider.split("/")[0] ?? "";
  return /^(?:codebuddy|workbuddy)/i.test(base);
}

function isCodeBuddyAgent(provider: string | undefined, providerIds: string[]): boolean {
  if (!provider) return false;
  const base = provider.split("/")[0];
  return providerIds.includes(base) || isCodeBuddyProviderName(provider);
}

interface ApplyOutcome {
  refreshedProviders: string[];
  agents: AgentReloadResult[];
  pending: boolean;
}

async function refreshAndReloadAgents(
  paseo: PaseoApi,
  options?: {
    current?: CurrentAuth | null;
    deferAgentIds?: ReadonlySet<string>;
    skipAgentIds?: ReadonlySet<string>;
    enterpriseEndpoint?: string | null;
  },
): Promise<ApplyOutcome> {
  const current =
    options?.current !== undefined ? options.current : await readCurrentAuth().catch(() => null);
  const { providerIds } = await syncProviderRegionEnv(paseo, current, {
    enterpriseEndpoint: options?.enterpriseEndpoint,
  });
  let refreshedProviders: string[] = [];
  try {
    await paseo.providers.refresh({ providers: providerIds });
    refreshedProviders = [...providerIds];
  } catch (error) {
    console.error("[codebuddy-accounts] provider refresh failed", error);
  }
  if (!providerIds.includes("workbuddy")) {
    try {
      await paseo.providers.refresh({ providers: ["workbuddy"] });
      refreshedProviders.push("workbuddy");
    } catch {
      // WorkBuddy provider may be unavailable in isolated tests or older setups.
    }
  }

  pendingReload = new Set<string>();
  const agents: AgentReloadResult[] = [];

  let entries: Array<{ agent?: Record<string, unknown> } & Record<string, unknown>> = [];
  try {
    const list = await paseo.agents.list();
    entries = (list.entries ?? []) as typeof entries;
  } catch (error) {
    console.error("[codebuddy-accounts] could not list agents", error);
  }

  for (const entry of entries) {
    const agent = (entry?.agent ?? entry) as Record<string, unknown>;
    const id = typeof agent.id === "string" ? agent.id : null;
    if (!id) continue;
    if (typeof agent.archivedAt === "string" && agent.archivedAt) continue;
    const provider = typeof agent.provider === "string" ? agent.provider : undefined;
    if (!isCodeBuddyAgent(provider, providerIds)) continue;
    const title = typeof agent.title === "string" ? agent.title : null;
    const status = typeof agent.status === "string" ? agent.status : "";

    if (status === "closed") continue;
    if (options?.skipAgentIds?.has(id)) continue;

    if (status === "running" || options?.deferAgentIds?.has(id)) {
      pendingReload.add(id);
      agents.push({
        agentId: id,
        title,
        ok: false,
        deferred: true,
        error: "正在运行，将在本轮结束后自动重载",
      });
      continue;
    }

    try {
      await paseo.agents.ref(id).reload();
      agents.push({ agentId: id, title, ok: true, deferred: false, error: null });
    } catch (error) {
      agents.push({ agentId: id, title, ok: false, deferred: false, error: errorMessage(error) });
    }
  }

  return { refreshedProviders, agents, pending: pendingReload.size > 0 };
}

async function flushPendingExternal(
  paseo: PaseoApi,
  options?: {
    deferAgentIds?: ReadonlySet<string>;
    skipAgentIds?: ReadonlySet<string>;
  },
): Promise<void> {
  if (!pendingExternalRefresh) return;
  pendingExternalRefresh = false;
  try {
    const outcome = await serialize(() =>
      refreshAndReloadAgents(paseo, {
        deferAgentIds: options?.deferAgentIds,
        skipAgentIds: options?.skipAgentIds,
      }),
    );
    console.error(
      `[codebuddy-accounts] refreshed after external account change: providers=${outcome.refreshedProviders.join(",")} agents=${outcome.agents.length}`,
    );
  } catch (error) {
    console.error("[codebuddy-accounts] refresh after external account change failed", error);
  }
}

/** Stores the Paseo API passed to handlers/hooks and flushes a change noticed while it was missing. */
export function rememberPaseoApi(
  paseo: PaseoApi,
  options?: { deferAgentId?: string; skipAgentId?: string },
): void {
  latestPaseo = paseo;
  if (pendingExternalRefresh) {
    const deferAgentIds = options?.deferAgentId ? new Set([options.deferAgentId]) : undefined;
    const skipAgentIds = options?.skipAgentId ? new Set([options.skipAgentId]) : undefined;
    void flushPendingExternal(paseo, { deferAgentIds, skipAgentIds });
  }
}

async function pollAuthFile(): Promise<void> {
  if (internalAuthWriteDepth > 0) return;
  let result = await readCurrentAuthForWatcher();
  if (
    result.status === "transient" ||
    (result.status === "missing" && lastSeenIdentity !== null && lastSeenIdentity !== undefined)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (internalAuthWriteDepth > 0) return;
    result = await readCurrentAuthForWatcher();
  }
  if (result.status === "transient") return;
  const current = result.status === "ok" ? result.current : null;
  const identity = authIdentityOf(current);
  if (lastSeenIdentity === undefined) {
    lastSeenIdentity = identity;
    return;
  }
  if (identity === lastSeenIdentity) return;
  lastSeenIdentity = identity;
  authRecoveryAttempts.clear();
  console.error(
    `[codebuddy-accounts] auth changed: ${current ? `${current.nickname} (${current.key})` : "signed out"}`,
  );
  await clearCodeBuddyProductCache().catch(() => undefined);
  pendingExternalRefresh = true;
  if (latestPaseo) {
    await flushPendingExternal(latestPaseo);
  }
}

/** Watches the shared CodeBuddy auth file so an account switch made in cc-switch applies here too. */
export function startExternalAuthWatcher(options?: {
  debounceMs?: number;
  pollIntervalMs?: number;
}): () => void {
  const debounceMs = options?.debounceMs ?? 150;
  const pollIntervalMs = options?.pollIntervalMs ?? 3000;
  let stopped = false;
  let busy = false;
  let rerunAfterBusy = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher | null = null;
  let watchedDir: string | null = null;

  const runPoll = () => {
    if (stopped) return;
    if (busy) {
      rerunAfterBusy = true;
      return;
    }
    busy = true;
    void pollAuthFile()
      .catch((error) => console.error("[codebuddy-accounts] auth watcher failed", error))
      .finally(() => {
        busy = false;
        if (rerunAfterBusy && !stopped) {
          rerunAfterBusy = false;
          runPoll();
        }
      });
  };

  const schedulePoll = () => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      runPoll();
    }, debounceMs);
    debounceTimer.unref?.();
  };

  const closeWatcher = () => {
    if (!watcher) return;
    try {
      watcher.close();
    } catch {
      // Ignore close errors.
    }
    watcher = null;
    watchedDir = null;
  };

  const ensureWatcher = () => {
    if (stopped) return;
    const authPath = primaryAuthPath();
    const dir = path.dirname(authPath);
    const baseName = path.basename(authPath);
    if (watcher && watchedDir === dir) return;
    closeWatcher();
    try {
      const nextWatcher = watch(dir, { persistent: false }, (_eventType, filename) => {
        if (stopped) return;
        if (filename) {
          const name = String(filename);
          if (name.endsWith(".tmp")) return;
          if (name !== baseName && !name.startsWith(AUTH_FILE_PREFIX)) return;
        }
        schedulePoll();
      });
      nextWatcher.on("error", () => {
        if (watcher === nextWatcher) {
          closeWatcher();
        }
      });
      watcher = nextWatcher;
      watchedDir = dir;
    } catch {
      // Auth directory may not exist yet; fallback poll will retry lazily.
      closeWatcher();
    }
  };

  void (async () => {
    try {
      const current = await readCurrentAuth();
      lastSeenIdentity = authIdentityOf(current);
    } catch {
      lastSeenIdentity = null;
    }
    ensureWatcher();
  })();

  const timer = setInterval(() => {
    if (stopped) return;
    ensureWatcher();
    runPoll();
  }, pollIntervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    clearInterval(timer);
    closeWatcher();
  };
}

/** Reloads a codebuddy agent after its turn ends when a switch happened mid-turn. */
export async function reloadDeferredAgent(paseo: PaseoApi, agentId: string): Promise<boolean> {
  if (!pendingReload.has(agentId)) return false;
  pendingReload.delete(agentId);
  try {
    await paseo.agents.ref(agentId).reload();
    console.error(`[codebuddy-accounts] reloaded agent after turn: ${agentId}`);
  } catch (error) {
    console.error(`[codebuddy-accounts] deferred agent reload failed: ${agentId}`, error);
  }
  return true;
}

export async function handleAgentOpenBefore(
  request: PluginSessionOpenRequest,
  paseo: PaseoApi,
): Promise<PluginSessionOpenRequest | undefined> {
  const wasPendingExternalRefresh = pendingExternalRefresh;
  rememberPaseoApi(paseo, { skipAgentId: request.agentId });
  if (request.purpose !== "interactive" || !isCodeBuddyProviderName(request.provider)) {
    return undefined;
  }

  const current = await readCurrentAuth().catch(() => null);
  const identityChanged =
    lastSeenIdentity !== undefined && authIdentityOf(current) !== lastSeenIdentity;
  if (wasPendingExternalRefresh || identityChanged) {
    await clearCodeBuddyProductCache().catch(() => undefined);
  }

  const targetEnv = await readCurrentRegionEnv().catch(() => null);
  const authRev = authIdentityRev(current);
  const nextEnv = { ...request.env };
  let changed = false;

  if (
    targetEnv &&
    !(nextEnv.CODEBUDDY_BASE_URL ?? "").trim() &&
    nextEnv.CODEBUDDY_INTERNET_ENVIRONMENT !== targetEnv
  ) {
    nextEnv.CODEBUDDY_INTERNET_ENVIRONMENT = targetEnv;
    changed = true;
  }
  if (authRev && nextEnv.PASEO_CODEBUDDY_AUTH_REV !== authRev) {
    nextEnv.PASEO_CODEBUDDY_AUTH_REV = authRev;
    changed = true;
  }

  if (!changed) return undefined;
  return { ...request, env: nextEnv };
}

export function isAuthFailureOutcome(outcome: PluginTurnOutcome | undefined): boolean {
  if (!outcome || outcome.kind !== "failed") return false;
  const code = typeof outcome.error?.code === "string" ? outcome.error.code.trim() : "";
  if (code === "401") return true;
  const message = typeof outcome.error?.message === "string" ? outcome.error.message : "";
  return AUTH_FAILURE_MESSAGE_PATTERN.test(message);
}

export function clearAuthRecoveryAttempt(agentId: string): void {
  authRecoveryAttempts.delete(agentId);
}

export async function recoverFromAuthFailure(
  paseo: PaseoApi,
  agent: { id: string; provider?: string },
  outcome: PluginTurnOutcome | undefined,
  options?: { cooldownMs?: number },
): Promise<{ recovered: boolean; reason: string }> {
  if (!isCodeBuddyProviderName(agent.provider) || !isAuthFailureOutcome(outcome)) {
    return { recovered: false, reason: "not-auth-error" };
  }
  const current = await readCurrentAuth().catch(() => null);
  const ccEndpoint = current
    ? await readCcSwitchEnterpriseEndpoint(current.key).catch(() => null)
    : null;
  const savedEndpoint = ccEndpoint ?? (await readSavedEnterpriseEndpoint().catch(() => null));
  const fingerprint = authRecoveryFingerprint(current, savedEndpoint);
  const prev = authRecoveryAttempts.get(agent.id);
  if (prev && prev.fingerprint === fingerprint) {
    console.error(
      `[codebuddy-accounts] skipped duplicate 401 auto-reload for agent ${agent.id} (unchanged credentials)`,
    );
    return { recovered: false, reason: "same-fingerprint" };
  }
  const cooldownMs = options?.cooldownMs ?? AUTH_RECOVERY_COOLDOWN_MS;
  if (prev && Date.now() - prev.at < cooldownMs) {
    return { recovered: false, reason: "cooldown" };
  }
  authRecoveryAttempts.set(agent.id, { fingerprint, at: Date.now() });

  let recovered = false;
  await serialize(async () => {
    const { providerIds } = await syncProviderRegionEnv(paseo, current, {
      enterpriseEndpoint: ccEndpoint,
    });
    try {
      await paseo.providers.refresh({ providers: providerIds });
    } catch (error) {
      console.error("[codebuddy-accounts] provider refresh failed during 401 recovery", error);
    }
    if (!providerIds.includes("workbuddy")) {
      try {
        await paseo.providers.refresh({ providers: ["workbuddy"] });
      } catch {
        // WorkBuddy provider may be unavailable in isolated tests or older setups.
      }
    }
    lastSeenIdentity = authIdentityOf(current);
    try {
      await paseo.agents.ref(agent.id).reload();
      recovered = true;
      console.error(`[codebuddy-accounts] auto-reloaded agent ${agent.id} after 401 auth error`);
    } catch (error) {
      console.error(`[codebuddy-accounts] 401 auto-reload failed for agent ${agent.id}`, error);
    }
  });

  return { recovered, reason: recovered ? "reloaded" : "reload-failed" };
}

function buildAccountInfo(
  key: string,
  entry: CcAccountEntry,
  current: CurrentAuth | null,
): AccountInfo {
  const rawJson = parseAuthJson(entry.raw);
  const uid = entry.uid ?? rawJson?.account?.uid ?? key.split("@")[0] ?? key;
  const domain =
    entry.domain ?? rawJson?.auth?.domain ?? rawJson?.account?.domain ?? key.split("@").slice(1).join("@");
  const nickname = entry.nickname?.trim() || rawJson?.account?.nickname?.trim() || uid;
  const enterpriseEndpoint =
    typeof entry.enterprise_endpoint === "string" && entry.enterprise_endpoint.trim()
      ? entry.enterprise_endpoint.trim()
      : null;
  return {
    key,
    uid,
    domain,
    nickname,
    region: regionOf(domain, enterpriseEndpoint),
    active: current?.key === key,
    fromCcSwitch: true,
    refreshExpiresAt: toMs(entry.refresh_expires_at ?? rawJson?.auth?.refreshExpiresAt ?? rawJson?.auth?.expiresAt),
    authenticatedAt: toMs(entry.authenticated_at),
    enterpriseEndpoint,
  };
}

export async function readAccountsState(paseo: PaseoApi): Promise<AccountsState> {
  await flushPendingExternal(paseo);

  let error: string | null = null;
  let current: CurrentAuth | null = null;
  try {
    current = await readCurrentAuth();
    if (!current) error = `未找到 CodeBuddy 登录状态：${primaryAuthPath()}`;
  } catch (readError) {
    error = errorMessage(readError);
  }

  let ccFile: CcAccountsFile = { accounts: {} };
  try {
    ccFile = await readCcSwitchFile();
  } catch (readError) {
    error = error ?? errorMessage(readError);
  }

  const savedEnterpriseEndpoint = await readSavedEnterpriseEndpoint().catch(() => null);

  const accounts: AccountInfo[] = [];
  for (const [key, entry] of Object.entries(ccFile.accounts ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    accounts.push(buildAccountInfo(key, entry, current));
  }
  if (current && !accounts.some((account) => account.key === current.key)) {
    const activeRegion = regionOf(current.domain, savedEnterpriseEndpoint);
    accounts.push({
      key: current.key,
      uid: current.uid,
      domain: current.domain,
      nickname: current.nickname,
      region: activeRegion,
      active: true,
      fromCcSwitch: false,
      refreshExpiresAt: current.refreshExpiresAt,
      authenticatedAt: current.authenticatedAt,
      enterpriseEndpoint: activeRegion === "enterprise" ? savedEnterpriseEndpoint : null,
    });
  }
  accounts.sort((left, right) => Number(right.active) - Number(left.active));

  const providersInfo = await readCodeBuddyProviders(paseo);
  return {
    ok: error === null,
    accounts,
    currentKey: current?.key ?? null,
    currentNickname: current?.nickname ?? null,
    currentDomain: current?.domain ?? null,
    providers: providersInfo.providerIds,
    authPath: current?.filePath ?? primaryAuthPath(),
    savedEnterpriseEndpoint,
    providerShadowed: providersInfo.providerShadowed,
    shadowedProviderExtends: providersInfo.shadowedProviderExtends,
    error,
  };
}

export async function switchAccount(key: string, paseo: PaseoApi): Promise<SwitchResult> {
  rememberPaseoApi(paseo);
  pendingExternalRefresh = false;
  return serialize(async () => {
    const ccFile = await readCcSwitchFile();
    const entry = ccFile.accounts?.[key];
    if (!entry) {
      return {
        ok: false,
        message: "账号不存在",
        error: "cc-switch 账号库中没有这个账号，请先同步当前登录或添加账号",
        currentKey: (await readCurrentAuth())?.key ?? null,
        refreshedProviders: [],
        agents: [],
        pending: pendingReload.size > 0,
      };
    }
    const rawJson = parseAuthJson(entry.raw);
    if (!rawJson?.auth?.accessToken) {
      return {
        ok: false,
        message: "账号数据无效",
        error: "该账号缺少 accessToken，无法用于登录",
        currentKey: (await readCurrentAuth())?.key ?? null,
        refreshedProviders: [],
        agents: [],
        pending: pendingReload.size > 0,
      };
    }
    const rawText = stripBom(
      typeof entry.raw === "string" ? entry.raw : JSON.stringify(entry.raw),
    );
    const authPath = resolveAuthFilePath();
    let current: CurrentAuth | null = null;
    internalAuthWriteDepth += 1;
    try {
      await writeFileAtomic(authPath, rawText);
      current = await readCurrentAuth();
      lastSeenIdentity = authIdentityOf(current);
    } finally {
      internalAuthWriteDepth = Math.max(0, internalAuthWriteDepth - 1);
    }
    authRecoveryAttempts.clear();
    const nickname = current?.nickname ?? entry.nickname ?? key;
    const entryEnterpriseEndpoint =
      typeof entry.enterprise_endpoint === "string" && entry.enterprise_endpoint.trim()
        ? entry.enterprise_endpoint.trim()
        : null;

    let applyError: string | null = null;
    let outcome: ApplyOutcome = { refreshedProviders: [], agents: [], pending: false };
    try {
      outcome = await refreshAndReloadAgents(paseo, {
        current,
        enterpriseEndpoint: entryEnterpriseEndpoint,
      });
    } catch (applyFailure) {
      applyError = errorMessage(applyFailure);
    }

    const deferredCount = outcome.agents.filter((agent) => agent.deferred).length;
    const failedCount = outcome.agents.filter((agent) => !agent.ok && !agent.deferred).length;
    let message = `已切换到 ${nickname}`;
    if (deferredCount > 0) message += `，${deferredCount} 个运行中的 Agent 将在本轮结束后重载`;
    if (failedCount > 0) message += `，${failedCount} 个 Agent 重载失败`;

    return {
      ok: true,
      message,
      error: applyError,
      currentKey: current?.key ?? key,
      refreshedProviders: outcome.refreshedProviders,
      agents: outcome.agents,
      pending: outcome.pending,
    };
  });
}

export async function refreshCodeBuddyAgents(paseo: PaseoApi): Promise<SwitchResult> {
  rememberPaseoApi(paseo);
  pendingExternalRefresh = false;
  authRecoveryAttempts.clear();
  return serialize(async () => {
    const current = await readCurrentAuth();
    let applyError: string | null = null;
    let outcome: ApplyOutcome = { refreshedProviders: [], agents: [], pending: false };
    try {
      outcome = await refreshAndReloadAgents(paseo, { current });
    } catch (applyFailure) {
      applyError = errorMessage(applyFailure);
    }
    return {
      ok: applyError === null,
      message:
        outcome.agents.length > 0
          ? `已刷新供应商并处理 ${outcome.agents.length} 个 CodeBuddy Agent`
          : "已刷新供应商，没有需要重载的 CodeBuddy Agent",
      error: applyError,
      currentKey: current?.key ?? null,
      refreshedProviders: outcome.refreshedProviders,
      agents: outcome.agents,
      pending: outcome.pending,
    };
  });
}

export async function syncCurrentAccountToCcSwitch(
  paseo: PaseoApi,
): Promise<{ ok: boolean; pending: boolean; message: string; error: string | null }> {
  rememberPaseoApi(paseo);
  await flushPendingExternal(paseo);
  return serialize(async () => {
    const current = await readCurrentAuth();
    if (!current) {
      return {
        ok: false,
        pending: pendingReload.size > 0,
        message: "同步失败",
        error: `未找到 CodeBuddy 登录状态：${primaryAuthPath()}`,
      };
    }
    const ccFile = await readCcSwitchFile();
    const accounts = { ...(ccFile.accounts ?? {}) };
    const previous = accounts[current.key];
    accounts[current.key] = {
      ...(previous ?? {}),
      uid: current.uid,
      domain: current.domain,
      nickname: current.nickname,
      refresh_expires_at: current.refreshExpiresAt,
      raw: current.rawText,
      authenticated_at:
        toMs(previous?.authenticated_at) !== null
          ? (previous?.authenticated_at as number)
          : current.authenticatedAt !== null
            ? Math.floor(current.authenticatedAt / 1000)
            : Math.floor(Date.now() / 1000),
    };
    await writeCcSwitchFile({ ...ccFile, accounts });
    return {
      ok: true,
      pending: pendingReload.size > 0,
      message: `已同步当前账号 ${current.nickname} 到 cc-switch`,
      error: null,
    };
  });
}

export async function removeCcSwitchAccount(
  key: string,
): Promise<{ ok: boolean; message: string; error: string | null }> {
  return serialize(async () => {
    const current = await readCurrentAuth();
    if (current?.key === key) {
      return {
        ok: false,
        message: "不能移除当前账号",
        error: "请先切换到其他账号，再移除这个账号",
      };
    }
    const ccFile = await readCcSwitchFile();
    if (!ccFile.accounts?.[key]) {
      return { ok: false, message: "账号不存在", error: "cc-switch 账号库中没有这个账号" };
    }
    const accounts = { ...ccFile.accounts };
    delete accounts[key];
    await writeCcSwitchFile({ ...ccFile, accounts });
    return { ok: true, message: "已从 cc-switch 移除账号", error: null };
  });
}

export interface LoggedInSessionPayload {
  account: Record<string, unknown>;
  auth: Record<string, unknown>;
  accounts: Array<Record<string, unknown>>;
}

export async function saveLoggedInAccount(
  sessionPayload: LoggedInSessionPayload,
  options: { switchNow: boolean; paseo?: PaseoApi | null; enterpriseEndpoint?: string | null },
): Promise<{ account: AccountInfo; switched: boolean; switchResult: SwitchResult | null }> {
  return serialize(async () => {
    const uid =
      typeof sessionPayload.account?.uid === "string" ? sessionPayload.account.uid.trim() : "";
    const accessToken =
      typeof sessionPayload.auth?.accessToken === "string"
        ? sessionPayload.auth.accessToken.trim()
        : "";
    if (!uid) {
      throw new Error("登录返回的账号信息缺少 uid");
    }
    if (!accessToken) {
      throw new Error("登录返回的凭据缺少 accessToken");
    }
    const domain =
      (typeof sessionPayload.auth?.domain === "string" && sessionPayload.auth.domain.trim()) ||
      (typeof sessionPayload.account?.domain === "string" && sessionPayload.account.domain.trim()) ||
      "";
    if (!domain) {
      throw new Error("登录返回的账号信息缺少 domain");
    }
    const nickname =
      (typeof sessionPayload.account?.nickname === "string" &&
        sessionPayload.account.nickname.trim()) ||
      uid;
    const key = accountKey(uid, domain);
    const rawText = JSON.stringify(sessionPayload);
    const refreshExpiresAt = toMs(
      sessionPayload.auth?.refreshExpiresAt ?? sessionPayload.auth?.expiresAt,
    );
    const claims = decodeJwtPayload(accessToken);
    const authTime = typeof claims?.auth_time === "number" ? claims.auth_time : null;
    const authenticatedAtMs = toMs(authTime ?? claims?.iat);
    const authenticatedAt =
      authenticatedAtMs !== null
        ? Math.floor(authenticatedAtMs / 1000)
        : Math.floor(Date.now() / 1000);

    const prevCurrent = await readCurrentAuth();
    const ccFile = await readCcSwitchFile();
    const accounts = { ...(ccFile.accounts ?? {}) };
    const previous = accounts[key];
    const normalizedEnterpriseEndpoint =
      options.enterpriseEndpoint?.trim() ||
      (typeof previous?.enterprise_endpoint === "string" && previous.enterprise_endpoint.trim()
        ? previous.enterprise_endpoint.trim()
        : null);
    accounts[key] = {
      ...(previous ?? {}),
      uid,
      domain,
      nickname,
      refresh_expires_at: refreshExpiresAt,
      raw: rawText,
      authenticated_at: authenticatedAt,
      ...(normalizedEnterpriseEndpoint ? { enterprise_endpoint: normalizedEnterpriseEndpoint } : {}),
    };
    await writeCcSwitchFile({ ...ccFile, accounts });

    const isSameActive = prevCurrent?.key === key;
    const shouldWriteActive = options.switchNow || isSameActive;
    if (options.paseo) {
      latestPaseo = options.paseo;
    }

    if (!shouldWriteActive) {
      return {
        account: buildAccountInfo(key, accounts[key], prevCurrent),
        switched: false,
        switchResult: null,
      };
    }

    pendingExternalRefresh = false;
    let current: CurrentAuth | null = null;
    internalAuthWriteDepth += 1;
    try {
      await writeFileAtomic(resolveAuthFilePath(), rawText);
      current = await readCurrentAuth();
      lastSeenIdentity = authIdentityOf(current);
    } finally {
      internalAuthWriteDepth = Math.max(0, internalAuthWriteDepth - 1);
    }
    authRecoveryAttempts.clear();

    const api = options.paseo ?? latestPaseo;
    let applyError: string | null = null;
    let outcome: ApplyOutcome = { refreshedProviders: [], agents: [], pending: false };
    if (api) {
      try {
        outcome = await refreshAndReloadAgents(api, {
          current,
          enterpriseEndpoint: normalizedEnterpriseEndpoint,
        });
      } catch (applyFailure) {
        applyError = errorMessage(applyFailure);
      }
    }

    const deferredCount = outcome.agents.filter((agent) => agent.deferred).length;
    const failedCount = outcome.agents.filter((agent) => !agent.ok && !agent.deferred).length;
    let message = isSameActive ? `已更新当前账号 ${nickname} 的登录状态` : `已登录并切换到 ${nickname}`;
    if (deferredCount > 0) message += `，${deferredCount} 个运行中的 Agent 将在本轮结束后重载`;
    if (failedCount > 0) message += `，${failedCount} 个 Agent 重载失败`;

    const switchResult: SwitchResult = {
      ok: true,
      message,
      error: applyError,
      currentKey: current?.key ?? key,
      refreshedProviders: outcome.refreshedProviders,
      agents: outcome.agents,
      pending: outcome.pending,
    };

    return {
      account: buildAccountInfo(key, accounts[key], current),
      switched: true,
      switchResult,
    };
  });
}
