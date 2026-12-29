import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  balanceToneFromRemaining,
  hashAccountKey,
  toneFromUsedPct,
  usedPctOf,
  windowFromUsedPct,
  type UsageAccount,
  type UsageReport,
  type UsageScope,
} from "@getpaseo/plugin/server/usage";

const AUTH_FILE = "Tencent-Cloud.coding-copilot.info";
const DEFAULT_CN_API_BASE = "https://www.codebuddy.cn";
const PERSONAL_SUMMARY_PATH = "/billing/meter/get-user-resource-summary";
const ENTERPRISE_USAGE_PATH = "/v2/billing/meter/get-enterprise-user-usage";
const ALLOWED_DOMAIN_SUFFIXES = [
  "codebuddy.cn",
  "codebuddy.ai",
  "workbuddy.cn",
  "workbuddy.ai",
  "copilot.tencent.com",
  "copilot-staging.tencent.com",
  "copilot.qq.com",
  "copilot-staging.qq.com",
] as const;
const BILLING_UTC_OFFSET_MS = 8 * 3600 * 1000;
const NEVER_EXPIRES_AFTER_MS = 10 * 365 * 24 * 3600 * 1000;

interface CodeBuddyAuth {
  accessToken?: string;
  expiresAt?: number | string;
  expiresIn?: number | string;
  lastRefreshTime?: number | string;
  domain?: string;
}

export interface CodeBuddyStore {
  account?: {
    uid?: string | number;
    nickname?: string;
    domain?: string;
    enterpriseId?: string | number;
  };
  auth?: CodeBuddyAuth;
}

interface SummaryPackage {
  PackageCode?: string;
  PackageName?: string;
  CapacityUnit?: string;
  CycleTotalCapacity?: string | number;
  CycleRemainCapacity?: string | number;
  CycleUsedCapacity?: string | number;
  TotalCount?: number;
}

export interface PersonalSummaryResponse {
  code?: number | string;
  msg?: string;
  message?: string;
  data?: {
    SubscriptionPackageName?: string;
    IsPaidUser?: boolean;
    Packages?: SummaryPackage[];
  };
}

export interface EnterpriseUsageResponse {
  code?: number | string;
  msg?: string;
  message?: string;
  data?: {
    limit_num?: string | number;
    limitNum?: string | number;
    used_num?: string | number;
    credit?: string | number;
    cycleEndTime?: string | number;
    cycle_end_time?: string | number;
  };
}

export interface ParsedSummaryPackage {
  id: string;
  label: string;
  remain: number;
  total: number;
  count: number;
}

export type ParsedPersonalSummary =
  | {
      ok: true;
      planLabel?: string;
      total: number;
      remaining: number;
      used: number;
      packages: ParsedSummaryPackage[];
    }
  | { ok: false; error: string };

export type ParsedEnterpriseUsage =
  | {
      ok: true;
      unlimited: boolean;
      total: number;
      remaining: number;
      used: number;
      resetsAt: string | null;
    }
  | { ok: false; error: string };

export interface UsageInput {
  path: string;
  accountKey: string;
}

/** Login store written by the CodeBuddy IDE extension on the daemon host. */
export function authStoreCandidates(): string[] {
  const override = process.env.CODEBUDDY_AUTH_STORE?.trim();
  if (override) return [override];

  const home = os.homedir();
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

export async function readStore(storePath: string): Promise<CodeBuddyStore> {
  const raw = await fs.readFile(storePath, "utf8");
  const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const parsed: unknown = JSON.parse(clean);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("CodeBuddy login store is not a JSON object");
  }
  const store = parsed as CodeBuddyStore;
  if (!store.auth || typeof store.auth !== "object" || !store.auth.accessToken) {
    throw new Error("CodeBuddy login store has no access token");
  }
  return store;
}

function normalizeId(value: string | number | undefined): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function normalizeDomain(store: CodeBuddyStore): string {
  return (store.auth?.domain ?? store.account?.domain ?? "")
    .trim()
    .replace(/\.+$/, "")
    .toLowerCase();
}

export function accountKeyFor(store: CodeBuddyStore): string {
  const uid = normalizeId(store.account?.uid) || "default";
  const domain = normalizeDomain(store);
  return hashAccountKey(domain ? `codebuddy:${uid}@${domain}` : `codebuddy:${uid}`);
}

export async function discover(scope: UsageScope): Promise<UsageAccount[]> {
  if (scope.kind !== "global") return [];

  for (const storePath of authStoreCandidates()) {
    let store: CodeBuddyStore;
    try {
      store = await readStore(storePath);
    } catch {
      continue;
    }
    const accountKey = accountKeyFor(store);
    return [
      {
        key: accountKey,
        label: "CodeBuddy",
        harness: "CodeBuddy",
        input: { path: storePath, accountKey },
      },
    ];
  }
  return [];
}

function rawNumberOrNull(value: string | number | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function nonNegativeNumber(value: string | number | undefined): number {
  const parsed = rawNumberOrNull(value);
  return parsed !== null && parsed > 0 ? parsed : 0;
}

function parseTimestampMs(value: number | string | undefined): number | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsedDate = Date.parse(trimmed);
      return Number.isFinite(parsedDate) ? parsedDate : null;
    }
  }
  const num = rawNumberOrNull(value);
  if (num === null || num <= 0) return null;
  return num < 1e12 ? num * 1000 : num;
}

function tokenExpiresAt(auth: CodeBuddyAuth): number | null {
  let expiresAt = parseTimestampMs(auth.expiresAt);
  if (expiresAt === null) {
    const refreshed = parseTimestampMs(auth.lastRefreshTime);
    const expiresIn = rawNumberOrNull(auth.expiresIn);
    if (refreshed !== null && expiresIn !== null && expiresIn > 0) {
      expiresAt = refreshed + expiresIn * 1000;
    }
  }

  const payload = auth.accessToken?.split(".")[1];
  if (payload) {
    try {
      const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      const exp =
        decoded && typeof decoded === "object" ? (decoded as { exp?: unknown }).exp : undefined;
      if (typeof exp === "number" && Number.isFinite(exp)) {
        const jwtExpiresAt = exp * 1000;
        expiresAt = expiresAt === null ? jwtExpiresAt : Math.min(expiresAt, jwtExpiresAt);
      }
    } catch {
      // Ignore malformed JWT payload and fall back to the store timestamp.
    }
  }
  return expiresAt;
}

export function apiBaseFor(store: CodeBuddyStore): string | null {
  const override = process.env.CODEBUDDY_USAGE_API_BASE?.trim();
  if (override) return override.replace(/\/+$/, "");
  const host = normalizeDomain(store);
  if (!host) return DEFAULT_CN_API_BASE;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  const allowed = ALLOWED_DOMAIN_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
  return allowed ? `https://${host}` : null;
}

export function isCreditUnit(unit: string | undefined): boolean {
  const normalized = (unit ?? "").trim().toLowerCase();
  return normalized === "" || normalized === "credit" || normalized === "credits";
}

export function parseBillingTimeToIso(
  value: string | number | undefined,
  nowMs = Date.now(),
): string | null {
  let ms: number | null = null;
  if (typeof value === "number") {
    ms = Number.isFinite(value) && value > 0 ? value : null;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      ms = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    } else {
      const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
      if (match) {
        const [, year, month, day, hour, minute, second] = match;
        const utcMs = Date.UTC(
          Number(year),
          Number(month) - 1,
          Number(day),
          Number(hour),
          Number(minute),
          Number(second),
        );
        ms = utcMs - BILLING_UTC_OFFSET_MS;
      }
    }
  }
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms - nowMs >= NEVER_EXPIRES_AFTER_MS) return null;
  return new Date(ms).toISOString();
}

function envelopeData<T>(
  payload: { code?: number | string; msg?: string; message?: string; data?: T },
): { ok: true; data: T } | { ok: false; error: string } {
  const rawCode = rawNumberOrNull(payload.code);
  if (rawCode !== null && rawCode !== 0) {
    const rawMsg = typeof payload.msg === "string" ? payload.msg : payload.message;
    const message =
      typeof rawMsg === "string" && rawMsg.trim()
        ? rawMsg.trim().slice(0, 120)
        : "request failed";
    return { ok: false, error: `CodeBuddy billing error ${rawCode}: ${message}` };
  }
  if (!payload.data || typeof payload.data !== "object" || Array.isArray(payload.data)) {
    return { ok: false, error: "CodeBuddy billing service returned no quota data" };
  }
  return { ok: true, data: payload.data };
}

export function parsePersonalSummary(payload: PersonalSummaryResponse): ParsedPersonalSummary {
  const unwrapped = envelopeData(payload);
  if (!unwrapped.ok) return unwrapped;

  const data = unwrapped.data;
  const rawPackages = Array.isArray(data.Packages) ? data.Packages : [];
  let total = 0;
  let remaining = 0;
  let used = 0;
  const packages: ParsedSummaryPackage[] = [];

  rawPackages.forEach((pkg, index) => {
    // Credits and cloud resource points (unit "point") are separate pools.
    // International bonus packs return singular "credit".
    if (!isCreditUnit(pkg.CapacityUnit)) return;

    const pkgRemain = nonNegativeNumber(pkg.CycleRemainCapacity);
    const pkgTotal = Math.max(nonNegativeNumber(pkg.CycleTotalCapacity), pkgRemain);
    const pkgUsed = nonNegativeNumber(pkg.CycleUsedCapacity);

    remaining += pkgRemain;
    total += pkgTotal;
    used += pkgUsed;

    const count =
      typeof pkg.TotalCount === "number" && Number.isFinite(pkg.TotalCount) && pkg.TotalCount > 0
        ? Math.floor(pkg.TotalCount)
        : 1;
    const label = pkg.PackageName?.trim() || pkg.PackageCode?.trim() || `Package ${index + 1}`;
    packages.push({
      id: `${pkg.PackageCode ?? "package"}-${index}`,
      label,
      remain: pkgRemain,
      total: pkgTotal,
      count,
    });
  });

  const safeRemain = Math.max(0, remaining);
  const safeTotal = Math.max(total, safeRemain);
  const safeUsed = used > 0 ? used : Math.max(0, safeTotal - safeRemain);
  const planLabel = data.SubscriptionPackageName?.trim() || undefined;

  return {
    ok: true,
    planLabel,
    total: safeTotal,
    remaining: safeRemain,
    used: safeUsed,
    packages,
  };
}

export function parseEnterpriseUsage(
  payload: EnterpriseUsageResponse,
  nowMs = Date.now(),
): ParsedEnterpriseUsage {
  const unwrapped = envelopeData(payload);
  if (!unwrapped.ok) return unwrapped;

  const data = unwrapped.data;
  const rawLimit = rawNumberOrNull(data.limit_num ?? data.limitNum);
  const used = nonNegativeNumber(data.used_num ?? data.credit);
  const unlimited = rawLimit !== null && rawLimit < 0;
  const total = unlimited ? 0 : Math.max(0, rawLimit ?? 0);
  const remaining = unlimited ? 0 : Math.max(0, total - used);
  const resetsAt = unlimited
    ? null
    : parseBillingTimeToIso(data.cycleEndTime ?? data.cycle_end_time, nowMs);

  return {
    ok: true,
    unlimited,
    total,
    remaining,
    used,
    resetsAt,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatNumber(value: number): string {
  return round2(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function buildUsageReport(input: {
  observedAt: string;
  planLabel?: string;
  unlimited?: boolean;
  total: number;
  remaining: number;
  used: number;
  resetsAt?: string | null;
  packages?: ParsedSummaryPackage[];
  showDetails?: boolean;
}): UsageReport {
  if (input.unlimited) {
    return {
      status: "available",
      planLabel: input.planLabel ?? "Enterprise",
      observedAt: input.observedAt,
      windows: [],
      balances: [
        {
          id: "credits",
          label: "Credits",
          shortLabel: "cr",
          used: round2(input.used),
          unit: "credits",
          tone: "ok",
        },
      ],
      details: [
        {
          id: "enterprise_limit",
          label: "Limit",
          value: "Unlimited",
          tone: "ok",
        },
      ],
    };
  }

  const safeRemain = Math.max(0, input.remaining);
  const safeTotal = Math.max(input.total, safeRemain);
  const derivedUsed = Math.max(0, safeTotal - safeRemain);
  const displayUsed = input.used > 0 ? input.used : derivedUsed;
  const usedPct = usedPctOf(derivedUsed, safeTotal);
  const tone =
    usedPct === null ? balanceToneFromRemaining(safeRemain) : toneFromUsedPct(usedPct);

  const details: NonNullable<Extract<UsageReport, { status: "available" }>["details"]> = [];
  if (safeTotal > 0) {
    details.push({
      id: "credits_quota",
      label: "Used / Total",
      value: `${formatNumber(displayUsed)} / ${formatNumber(safeTotal)}`,
    });
  }
  if (input.showDetails && input.packages) {
    for (const pkg of input.packages) {
      details.push({
        id: pkg.id,
        label: pkg.label,
        value: `${formatNumber(pkg.remain)} / ${formatNumber(pkg.total)}${
          pkg.count > 1 ? ` (×${pkg.count})` : ""
        }`,
        tone: pkg.remain > 0 ? "default" : "warning",
      });
    }
  }

  return {
    status: "available",
    ...(input.planLabel ? { planLabel: input.planLabel } : {}),
    observedAt: input.observedAt,
    windows:
      usedPct === null
        ? []
        : [
            windowFromUsedPct({
              id: "credits",
              label: "Credits",
              shortLabel: "cr",
              summary: true,
              utilizationPct: usedPct,
              resetsAt: input.resetsAt ?? null,
              tone,
            }),
          ],
    // Omit `used` and `limit` so Paseo renders remaining credits instead of forcing `used / limit`.
    balances: [
      {
        id: "credits",
        label: "Credits",
        shortLabel: "cr",
        remaining: round2(safeRemain),
        unit: "credits",
        ...(input.resetsAt ? { resetsAt: input.resetsAt } : {}),
        tone,
      },
    ],
    ...(details.length > 0 ? { details } : {}),
  };
}

function retryAtFrom(response: Response): string | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return new Date(Date.now() + seconds * 1000).toISOString();
  }
  const date = Date.parse(header);
  if (Number.isFinite(date) && date > Date.now()) return new Date(date).toISOString();
  return undefined;
}

export async function fetchReport(input: UsageInput): Promise<UsageReport> {
  const store = await readStore(input.path);
  const auth = store.auth;
  if (!auth?.accessToken) throw new Error("CodeBuddy login store has no access token");

  if (accountKeyFor(store) !== input.accountKey) {
    throw new Error("CodeBuddy login changed to another account");
  }

  const expiresAt = tokenExpiresAt(auth);
  if (expiresAt !== null && expiresAt <= Date.now()) {
    return {
      status: "unavailable",
      problem: {
        kind: "expired",
        expiresAt: new Date(expiresAt).toISOString(),
        refreshedBy: "codebuddy",
      },
    };
  }

  const apiBase = apiBaseFor(store);
  if (!apiBase) {
    return { status: "error", error: "Unrecognized CodeBuddy account domain" };
  }

  const uid = normalizeId(store.account?.uid);
  const domain = normalizeDomain(store);
  const enterpriseId = normalizeId(store.account?.enterpriseId);
  const isEnterprise = enterpriseId.length > 0;
  const endpoint = isEnterprise ? ENTERPRISE_USAGE_PATH : PERSONAL_SUMMARY_PATH;

  const headers: Record<string, string> = {
    authorization: `Bearer ${auth.accessToken}`,
    accept: "application/json",
    "content-type": "application/json",
    "accept-language": "en",
    "x-product": "SaaS",
  };
  if (uid) headers["x-user-id"] = uid;
  if (domain) headers["x-domain"] = domain;
  if (isEnterprise) {
    headers["x-enterprise-id"] = enterpriseId;
    headers["x-tenant-id"] = enterpriseId;
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let response: Response;
  try {
    response = await fetch(`${apiBase}${endpoint}`, {
      method: "POST",
      headers,
      body: "{}",
      signal: controller.signal,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.name : "request failed";
    return { status: "error", error: `Could not reach the CodeBuddy billing service (${reason})` };
  } finally {
    clearTimeout(timeout);
  }

  if (response.status === 401 || response.status === 403) {
    return {
      status: "unavailable",
      problem: { kind: "rejected", status: response.status, refreshedBy: "codebuddy" },
    };
  }
  if (!response.ok) {
    return {
      status: "error",
      error: `CodeBuddy billing service returned HTTP ${response.status}`,
      retryAt: response.status === 429 ? retryAtFrom(response) : undefined,
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { status: "error", error: "CodeBuddy billing service returned invalid JSON" };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { status: "error", error: "CodeBuddy billing service returned invalid JSON" };
  }

  const observedAt = new Date(startedAt).toISOString();
  // Set CODEBUDDY_USAGE_DETAILS=1 to include per-package credit rows in the report.
  const showDetails = process.env.CODEBUDDY_USAGE_DETAILS?.trim() === "1";

  if (isEnterprise) {
    const parsed = parseEnterpriseUsage(payload as EnterpriseUsageResponse, startedAt);
    if (!parsed.ok) return { status: "error", error: parsed.error };
    return buildUsageReport({
      observedAt,
      planLabel: "Enterprise",
      unlimited: parsed.unlimited,
      total: parsed.total,
      remaining: parsed.remaining,
      used: parsed.used,
      resetsAt: parsed.resetsAt,
    });
  }

  const parsed = parsePersonalSummary(payload as PersonalSummaryResponse);
  if (!parsed.ok) return { status: "error", error: parsed.error };
  return buildUsageReport({
    observedAt,
    planLabel: parsed.planLabel,
    total: parsed.total,
    remaining: parsed.remaining,
    used: parsed.used,
    packages: parsed.packages,
    showDetails,
  });
}
