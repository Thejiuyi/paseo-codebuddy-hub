import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const AUTH_FILE_NAME = "Tencent-Cloud.coding-copilot.info";
const AUTH_FILE_PREFIX = "Tencent-Cloud.coding-copilot";

interface AuthJson {
  account?: { uid?: string; domain?: string };
  auth?: { domain?: string };
}

interface CcAccountEntry {
  enterprise_endpoint?: string | null;
}

interface CcAccountsFile {
  accounts?: Record<string, CcAccountEntry>;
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

function authDirectory(): string {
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

async function readCurrentAuthDomainAndKey(): Promise<{ domain: string; key: string } | null> {
  const filePath = await resolveExistingAuthFilePath();
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
  const parsed = parseJson(rawText);
  if (!parsed || typeof parsed !== "object") return null;
  const json = parsed as AuthJson;
  const uid = json.account?.uid;
  if (!uid) return null;
  const domain = json.auth?.domain ?? json.account?.domain ?? "";
  return { domain, key: `${uid}@${domain}` };
}

async function readCcSwitchEnterpriseEndpoint(key: string): Promise<string | null> {
  const filePath = ccSwitchAccountsPath();
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
  const parsed = parseJson(rawText);
  if (!parsed || typeof parsed !== "object") return null;
  const file = parsed as CcAccountsFile;
  const raw = file.accounts?.[key]?.enterprise_endpoint;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export async function readCurrentRegionEnv(): Promise<CodeBuddyInternetEnvironment | null> {
  const current = await readCurrentAuthDomainAndKey().catch(() => null);
  if (!current) return null;
  const ccEndpoint = await readCcSwitchEnterpriseEndpoint(current.key).catch(() => null);
  const savedEndpoint = ccEndpoint ?? (await readSavedEnterpriseEndpoint().catch(() => null));
  return resolveInternetEnvironment(current.domain, savedEndpoint);
}
