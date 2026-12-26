import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  ApiKeyMode,
  BatchModelItemInput,
  CustomModelInfo,
  CustomModelProtocol,
  ModelDraftInput,
  ProviderGroupInfo,
  ProviderMutationResult,
  ProvidersState,
  RemoteModelOption,
} from "../shared/providers.ts";

export interface PaseoRefreshLike {
  providers?: {
    refresh?: (args: { providers: string[] }) => Promise<unknown>;
  };
}

type RawModelRecord = Record<string, unknown>;

interface RawModelsDocument {
  filePath: string;
  fileExists: boolean;
  models: RawModelRecord[];
  otherRootFields: Record<string, unknown>;
  hadAvailableModels: boolean;
  availableModels: string[] | undefined;
}

const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]+$/;
const URL_PREFIX_RE = /^(?:https?:\/\/|\$\{[A-Za-z_][A-Za-z0-9_]*\})/i;
const RESPONSES_APIS = new Set([
  "openai-responses",
  "openai-codex-responses",
  "azure-openai-responses",
]);
const FETCH_TIMEOUT_MS = 10_000;
const REFRESH_PROVIDER_IDS = ["codebuddy-code", "workbuddy"] as const;

let opQueue: Promise<unknown> = Promise.resolve();

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = opQueue.then(work, work);
  opQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

export function resolveModelsJsonPath(): string {
  const override = process.env.CODEBUDDY_CONFIG_DIR?.trim();
  if (override) return path.join(override, "models.json");
  return path.join(os.homedir(), ".codebuddy", "models.json");
}

function splitUrlSuffix(url: string): { base: string; suffix: string } {
  const qIndex = url.search(/[?#]/);
  if (qIndex >= 0) {
    return { base: url.slice(0, qIndex), suffix: url.slice(qIndex) };
  }
  return { base: url, suffix: "" };
}

function stripTrailingEndpointSegments(urlPath: string): string {
  let current = urlPath.replace(/\/+$/, "");
  const segments = ["/chat/completions", "/responses", "/messages", "/models"];
  let changed = true;
  while (changed) {
    changed = false;
    for (const seg of segments) {
      if (current.toLowerCase().endsWith(seg)) {
        current = current.slice(0, -seg.length).replace(/\/+$/, "");
        changed = true;
      }
    }
  }
  return current;
}

function isResponsesEndpointUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).pathname.replace(/\/+$/, "").toLowerCase().endsWith("/responses");
  } catch {
    const { base } = splitUrlSuffix(trimmed);
    return base.replace(/\/+$/, "").toLowerCase().endsWith("/responses");
  }
}

export function normalizeBaseEndpoint(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const cleanedPath = stripTrailingEndpointSegments(parsed.pathname);
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${cleanedPath}`;
  } catch {
    const { base } = splitUrlSuffix(trimmed);
    return stripTrailingEndpointSegments(base).toLowerCase();
  }
}

function displayUrlFor(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  const { base } = splitUrlSuffix(trimmed);
  return stripTrailingEndpointSegments(base) || trimmed;
}

function groupKeyFor(vendor: string, url: string): string {
  const normalizedVendor = (vendor.trim() || "Custom").toLowerCase();
  return `${normalizedVendor}::${normalizeBaseEndpoint(url)}`;
}

function inferProtocol(raw: RawModelRecord): CustomModelProtocol {
  if (raw.useCustomProtocol === true) return "custom-url";
  const api = typeof raw.api === "string" ? raw.api.trim() : undefined;
  if (api && RESPONSES_APIS.has(api)) return "openai-responses";
  if (api === undefined && typeof raw.url === "string" && isResponsesEndpointUrl(raw.url)) {
    return "openai-responses";
  }
  return "openai-completions";
}

function applyProtocolToModel(target: RawModelRecord, protocol: CustomModelProtocol): void {
  if (protocol === "custom-url") {
    target.useCustomProtocol = true;
    if (typeof target.api === "string" && RESPONSES_APIS.has(target.api)) {
      delete target.api;
    }
    return;
  }
  target.useCustomProtocol = false;
  if (protocol === "openai-responses") {
    target.api = "openai-responses";
  } else if (typeof target.api === "string" && RESPONSES_APIS.has(target.api)) {
    delete target.api;
  }
}

export function inspectApiKey(rawKey: unknown): {
  hasApiKey: boolean;
  apiKeyMode: ApiKeyMode;
  apiKeyPreview: string | null;
} {
  if (rawKey === undefined || rawKey === null) {
    return { hasApiKey: false, apiKeyMode: "none", apiKeyPreview: null };
  }
  if (typeof rawKey === "string") {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      return { hasApiKey: false, apiKeyMode: "none", apiKeyPreview: null };
    }
    if (trimmed.startsWith("${") && trimmed.includes("}")) {
      return { hasApiKey: true, apiKeyMode: "env", apiKeyPreview: trimmed };
    }
    let preview: string;
    if (trimmed.length <= 8) {
      preview = "••••";
    } else if (trimmed.toLowerCase().startsWith("sk-") && trimmed.length > 10) {
      preview = `${trimmed.slice(0, 5)}…${trimmed.slice(-4)}`;
    } else {
      preview = `${trimmed.slice(0, 2)}…${trimmed.slice(-2)}`;
    }
    return { hasApiKey: true, apiKeyMode: "plaintext", apiKeyPreview: preview };
  }
  if (isRecord(rawKey)) {
    return { hasApiKey: true, apiKeyMode: "encrypted", apiKeyPreview: "Encrypted" };
  }
  return { hasApiKey: false, apiKeyMode: "none", apiKeyPreview: null };
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rawToModelInfo(raw: RawModelRecord): CustomModelInfo | null {
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;
  const vendor = typeof raw.vendor === "string" && raw.vendor.trim() ? raw.vendor.trim() : "Custom";
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
  const protocol = inferProtocol(raw);
  const keyInfo = inspectApiKey(raw.apiKey);
  return {
    id,
    name,
    vendor,
    url,
    protocol,
    hasApiKey: keyInfo.hasApiKey,
    apiKeyMode: keyInfo.apiKeyMode,
    apiKeyPreview: keyInfo.apiKeyPreview,
    maxInputTokens: toFiniteNumber(raw.maxInputTokens),
    maxOutputTokens: toFiniteNumber(raw.maxOutputTokens),
    temperature: toFiniteNumber(raw.temperature),
    supportsToolCall: raw.supportsToolCall !== false,
    supportsImages: raw.supportsImages === true,
    supportsReasoning: raw.supportsReasoning === true,
    disabled: raw.disabled === true,
    groupKey: groupKeyFor(vendor, url),
  };
}

function stateFromDocument(doc: RawModelsDocument): ProvidersState {
  const groupMap = new Map<string, ProviderGroupInfo>();
  let totalModels = 0;
  let enabledModels = 0;

  for (const raw of doc.models) {
    const info = rawToModelInfo(raw);
    if (!info) continue;
    totalModels += 1;
    if (!info.disabled) enabledModels += 1;

    let group = groupMap.get(info.groupKey);
    if (!group) {
      group = {
        groupKey: info.groupKey,
        vendor: info.vendor,
        url: info.url,
        displayUrl: displayUrlFor(info.url),
        protocol: info.protocol,
        hasApiKey: info.hasApiKey,
        apiKeyMode: info.apiKeyMode,
        apiKeyPreview: info.apiKeyPreview,
        enabledCount: 0,
        totalCount: 0,
        models: [],
      };
      groupMap.set(info.groupKey, group);
    }
    group.models.push(info);
    group.totalCount += 1;
    if (!info.disabled) group.enabledCount += 1;
    if (!group.hasApiKey && info.hasApiKey) {
      group.hasApiKey = info.hasApiKey;
      group.apiKeyMode = info.apiKeyMode;
      group.apiKeyPreview = info.apiKeyPreview;
    }
  }

  return {
    ok: true,
    path: doc.filePath,
    fileExists: doc.fileExists,
    groups: Array.from(groupMap.values()),
    totalModels,
    enabledModels,
    error: null,
  };
}

async function readRawModelsDocument(): Promise<RawModelsDocument> {
  const filePath = resolveModelsJsonPath();
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return {
        filePath,
        fileExists: false,
        models: [],
        otherRootFields: {},
        hadAvailableModels: false,
        availableModels: undefined,
      };
    }
    throw error;
  }

  const cleaned = stripBom(rawText).trim();
  if (!cleaned) {
    return {
      filePath,
      fileExists: true,
      models: [],
      otherRootFields: {},
      hadAvailableModels: false,
      availableModels: undefined,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new Error(`无法解析 ${filePath}：${errorMessage(error)}`);
  }

  if (Array.isArray(parsed)) {
    return {
      filePath,
      fileExists: true,
      models: parsed.filter(isRecord),
      otherRootFields: {},
      hadAvailableModels: false,
      availableModels: undefined,
    };
  }

  if (!isRecord(parsed)) {
    throw new Error(`${filePath} 格式无效：根节点必须是对象或模型数组`);
  }

  const otherRootFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "models" || key === "availableModels") continue;
    otherRootFields[key] = value;
  }

  const hadAvailableModels = Array.isArray(parsed.availableModels);
  const availableModels = hadAvailableModels
    ? (parsed.availableModels as unknown[]).filter((item): item is string => typeof item === "string")
    : undefined;
  const models = Array.isArray(parsed.models) ? parsed.models.filter(isRecord) : [];

  return {
    filePath,
    fileExists: true,
    models,
    otherRootFields,
    hadAvailableModels,
    availableModels,
  };
}

async function writeRawModelsDocument(doc: RawModelsDocument): Promise<void> {
  const dir = path.dirname(doc.filePath);
  await fs.mkdir(dir, { recursive: true });

  const payload: Record<string, unknown> = {
    ...doc.otherRootFields,
    models: doc.models,
  };
  if (doc.hadAvailableModels) {
    payload.availableModels = doc.availableModels ?? [];
  }

  const content = `${JSON.stringify(payload, null, 2)}\n`;
  const tempPath = `${doc.filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tempPath, content, "utf8");
    try {
      await fs.rename(tempPath, doc.filePath);
    } catch (renameError) {
      const code = (renameError as NodeJS.ErrnoException)?.code;
      if (code === "EPERM" || code === "EBUSY" || code === "EXDEV" || code === "EACCES") {
        await fs.writeFile(doc.filePath, content, "utf8");
      } else {
        throw renameError;
      }
    }
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
  doc.fileExists = true;
}

function validateModelId(id: string): string | null {
  const trimmed = id.trim();
  if (!trimmed) return "请填写模型 ID";
  if (!MODEL_ID_RE.test(trimmed)) return "模型 ID 仅允许字母、数字与 . _ : - /";
  return null;
}

function validateEndpointUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return "请填写接口 URL";
  if (!URL_PREFIX_RE.test(trimmed)) return "URL 需以 http://、https:// 或 ${ENV_VAR} 开头";
  return null;
}

function validateNumericFields(fields: {
  maxInputTokens?: number | null;
  maxOutputTokens?: number | null;
  temperature?: number | null;
}): string | null {
  if (fields.maxInputTokens !== undefined && fields.maxInputTokens !== null) {
    if (!Number.isInteger(fields.maxInputTokens) || fields.maxInputTokens < 1) {
      return "最大输入 Tokens 必须是正整数";
    }
  }
  if (fields.maxOutputTokens !== undefined && fields.maxOutputTokens !== null) {
    if (!Number.isInteger(fields.maxOutputTokens) || fields.maxOutputTokens < 1) {
      return "最大输出 Tokens 必须是正整数";
    }
  }
  if (fields.temperature !== undefined && fields.temperature !== null) {
    if (!Number.isFinite(fields.temperature) || fields.temperature < 0 || fields.temperature > 2) {
      return "Temperature 必须在 0 到 2 之间";
    }
  }
  return null;
}

function applyOptionalNumber(target: RawModelRecord, key: string, value: number | null | undefined): void {
  if (value === undefined) return;
  if (value === null) {
    delete target[key];
    return;
  }
  target[key] = value;
}

function syncAvailableModelsAdd(doc: RawModelsDocument, id: string): void {
  if (!doc.hadAvailableModels) return;
  const list = doc.availableModels ?? [];
  if (!list.includes(id)) list.push(id);
  doc.availableModels = list;
}

function syncAvailableModelsRemove(doc: RawModelsDocument, ids: ReadonlySet<string>): void {
  if (!doc.hadAvailableModels) return;
  doc.availableModels = (doc.availableModels ?? []).filter((item) => !ids.has(item));
}

function syncAvailableModelsRename(
  doc: RawModelsDocument,
  previousId: string,
  nextId: string,
  enabled: boolean,
): void {
  if (!doc.hadAvailableModels) return;
  const current = doc.availableModels ?? [];
  const next: string[] = [];
  let replaced = false;
  for (const item of current) {
    if (item === previousId) {
      if (enabled && !next.includes(nextId)) {
        next.push(nextId);
      }
      replaced = true;
    } else if (!next.includes(item)) {
      next.push(item);
    }
  }
  if (!replaced && enabled && !next.includes(nextId)) {
    next.push(nextId);
  }
  doc.availableModels = next;
}

export async function refreshPaseoCatalog(paseo?: PaseoRefreshLike): Promise<string[]> {
  const refresh = paseo?.providers?.refresh;
  if (typeof refresh !== "function") return [];
  const refreshed: string[] = [];
  for (const providerId of REFRESH_PROVIDER_IDS) {
    try {
      await refresh({ providers: [providerId] });
      refreshed.push(providerId);
    } catch {
      // Provider may be absent or unconfigured in this host / test environment.
    }
  }
  return refreshed;
}

async function failureResult(message: string, error: string): Promise<ProviderMutationResult> {
  let state: ProvidersState;
  try {
    state = await listProviders();
  } catch (readError) {
    state = {
      ok: false,
      path: resolveModelsJsonPath(),
      fileExists: false,
      groups: [],
      totalModels: 0,
      enabledModels: 0,
      error: errorMessage(readError),
    };
  }
  return {
    ok: false,
    message,
    error,
    refreshedProviders: [],
    state,
  };
}

export async function listProviders(): Promise<ProvidersState> {
  try {
    const doc = await readRawModelsDocument();
    return stateFromDocument(doc);
  } catch (error) {
    return {
      ok: false,
      path: resolveModelsJsonPath(),
      fileExists: false,
      groups: [],
      totalModels: 0,
      enabledModels: 0,
      error: errorMessage(error),
    };
  }
}

export async function saveCustomModel(
  input: { previousId?: string; model: ModelDraftInput },
  paseo?: PaseoRefreshLike,
): Promise<ProviderMutationResult> {
  const draft = input.model;
  const id = draft.id.trim();
  const url = draft.url.trim();
  const vendor = draft.vendor.trim() || "Custom";
  const name = draft.name?.trim() || id;
  const previousId = input.previousId?.trim() || undefined;

  const idErr = validateModelId(id);
  if (idErr) return failureResult("保存失败", idErr);
  const urlErr = validateEndpointUrl(url);
  if (urlErr) return failureResult("保存失败", urlErr);
  const numErr = validateNumericFields(draft);
  if (numErr) return failureResult("保存失败", numErr);

  return serialize(async () => {
    const doc = await readRawModelsDocument();
    const existingIndex = previousId
      ? doc.models.findIndex((item) => item.id === previousId)
      : doc.models.findIndex((item) => item.id === id);

    if (previousId && existingIndex < 0) {
      return failureResult("保存失败", `未找到待编辑的模型：${previousId}`);
    }

    const duplicateIndex = doc.models.findIndex(
      (item, idx) => item.id === id && idx !== existingIndex,
    );
    if (duplicateIndex >= 0) {
      return failureResult("保存失败", `模型 ID 已存在：${id}`);
    }

    const existing = existingIndex >= 0 ? doc.models[existingIndex] : undefined;
    const next: RawModelRecord = existing ? { ...existing } : {};

    next.id = id;
    next.name = name;
    next.vendor = vendor;
    next.url = url;
    applyProtocolToModel(next, draft.protocol);

    if (draft.clearApiKey === true) {
      delete next.apiKey;
    } else if (typeof draft.apiKey === "string" && draft.apiKey.trim().length > 0) {
      next.apiKey = draft.apiKey.trim();
    } else if (existing && existing.apiKey !== undefined) {
      next.apiKey = existing.apiKey;
    } else if (draft.inheritApiKeyFromModelId?.trim()) {
      const sibling = doc.models.find((item) => item.id === draft.inheritApiKeyFromModelId?.trim());
      if (sibling && sibling.apiKey !== undefined) {
        next.apiKey = cloneValue(sibling.apiKey);
      }
    }

    applyOptionalNumber(next, "maxInputTokens", draft.maxInputTokens);
    applyOptionalNumber(next, "maxOutputTokens", draft.maxOutputTokens);
    applyOptionalNumber(next, "temperature", draft.temperature);

    next.supportsToolCall = draft.supportsToolCall;
    next.supportsImages = draft.supportsImages;
    next.supportsReasoning = draft.supportsReasoning;

    if (draft.disabled === true) {
      next.disabled = true;
    } else if (draft.disabled === false || !existing) {
      delete next.disabled;
    }

    const isEnabled = next.disabled !== true;
    if (existingIndex >= 0) {
      doc.models[existingIndex] = next;
      const oldId = previousId ?? String(existing?.id ?? id);
      if (oldId !== id) {
        syncAvailableModelsRename(doc, oldId, id, isEnabled);
      } else if (isEnabled) {
        syncAvailableModelsAdd(doc, id);
      } else {
        syncAvailableModelsRemove(doc, new Set([id]));
      }
    } else {
      doc.models.push(next);
      if (isEnabled) {
        syncAvailableModelsAdd(doc, id);
      }
    }

    await writeRawModelsDocument(doc);
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      message: existingIndex >= 0 ? `已更新模型 ${id}` : `已添加模型 ${id}`,
      error: null,
      refreshedProviders,
      state: stateFromDocument(doc),
    };
  });
}

export async function addProviderModels(
  input: {
    vendor: string;
    url: string;
    protocol: CustomModelProtocol;
    apiKey?: string;
    models: BatchModelItemInput[];
  },
  paseo?: PaseoRefreshLike,
): Promise<ProviderMutationResult> {
  const vendor = input.vendor.trim() || "Custom";
  const url = input.url.trim();
  const urlErr = validateEndpointUrl(url);
  if (urlErr) return failureResult("添加供应商失败", urlErr);

  if (!input.models || input.models.length === 0) {
    return failureResult("添加供应商失败", "请至少添加一个模型 ID");
  }

  const seenBatchIds = new Set<string>();
  for (const item of input.models) {
    const id = item.id.trim();
    const idErr = validateModelId(id);
    if (idErr) return failureResult("添加供应商失败", `${id || "(空)"}：${idErr}`);
    if (seenBatchIds.has(id)) {
      return failureResult("添加供应商失败", `提交列表中存在重复的模型 ID：${id}`);
    }
    seenBatchIds.add(id);
    const numErr = validateNumericFields(item);
    if (numErr) return failureResult("添加供应商失败", `${id}：${numErr}`);
  }

  const trimmedKey = input.apiKey?.trim() || "";

  return serialize(async () => {
    const doc = await readRawModelsDocument();
    const existingIds = new Set(
      doc.models.map((item) => (typeof item.id === "string" ? item.id : "")).filter(Boolean),
    );
    for (const id of seenBatchIds) {
      if (existingIds.has(id)) {
        return failureResult("添加供应商失败", `模型 ID 已存在：${id}`);
      }
    }

    for (const item of input.models) {
      const id = item.id.trim();
      const record: RawModelRecord = {
        id,
        name: item.name?.trim() || id,
        vendor,
        url,
        supportsToolCall: item.supportsToolCall,
        supportsImages: item.supportsImages,
        supportsReasoning: item.supportsReasoning,
      };
      applyProtocolToModel(record, input.protocol);
      if (trimmedKey) {
        record.apiKey = trimmedKey;
      }
      applyOptionalNumber(record, "maxInputTokens", item.maxInputTokens);
      applyOptionalNumber(record, "maxOutputTokens", item.maxOutputTokens);
      applyOptionalNumber(record, "temperature", item.temperature);
      doc.models.push(record);
      syncAvailableModelsAdd(doc, id);
    }

    await writeRawModelsDocument(doc);
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      message: `已添加供应商 ${vendor}（${input.models.length} 个模型）`,
      error: null,
      refreshedProviders,
      state: stateFromDocument(doc),
    };
  });
}

export async function updateProviderGroup(
  input: {
    groupKey: string;
    vendor: string;
    url: string;
    protocol: CustomModelProtocol;
    apiKey?: string;
    clearApiKey?: boolean;
  },
  paseo?: PaseoRefreshLike,
): Promise<ProviderMutationResult> {
  const vendor = input.vendor.trim() || "Custom";
  const url = input.url.trim();
  const urlErr = validateEndpointUrl(url);
  if (urlErr) return failureResult("更新供应商失败", urlErr);

  const trimmedKey = input.apiKey?.trim() || "";

  return serialize(async () => {
    const doc = await readRawModelsDocument();
    let updatedCount = 0;

    doc.models = doc.models.map((raw) => {
      const info = rawToModelInfo(raw);
      if (!info || info.groupKey !== input.groupKey) return raw;
      updatedCount += 1;
      const next: RawModelRecord = {
        ...raw,
        vendor,
        url,
      };
      applyProtocolToModel(next, input.protocol);
      if (input.clearApiKey === true) {
        delete next.apiKey;
      } else if (trimmedKey) {
        next.apiKey = trimmedKey;
      }
      return next;
    });

    if (updatedCount === 0) {
      return failureResult("更新供应商失败", "未找到对应的供应商分组");
    }

    await writeRawModelsDocument(doc);
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      message: `已更新供应商 ${vendor}（${updatedCount} 个模型）`,
      error: null,
      refreshedProviders,
      state: stateFromDocument(doc),
    };
  });
}

export async function deleteCustomModel(
  id: string,
  paseo?: PaseoRefreshLike,
): Promise<ProviderMutationResult> {
  const targetId = id.trim();
  if (!targetId) return failureResult("删除失败", "缺少模型 ID");

  return serialize(async () => {
    const doc = await readRawModelsDocument();
    const before = doc.models.length;
    doc.models = doc.models.filter((item) => item.id !== targetId);
    if (doc.models.length === before) {
      return failureResult("删除失败", `未找到模型：${targetId}`);
    }
    syncAvailableModelsRemove(doc, new Set([targetId]));
    await writeRawModelsDocument(doc);
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      message: `已删除模型 ${targetId}`,
      error: null,
      refreshedProviders,
      state: stateFromDocument(doc),
    };
  });
}

export async function deleteProviderGroup(
  groupKey: string,
  paseo?: PaseoRefreshLike,
): Promise<ProviderMutationResult> {
  return serialize(async () => {
    const doc = await readRawModelsDocument();
    const removedIds = new Set<string>();
    let vendorLabel = "";
    const remaining: RawModelRecord[] = [];

    for (const raw of doc.models) {
      const info = rawToModelInfo(raw);
      if (info && info.groupKey === groupKey) {
        removedIds.add(info.id);
        if (!vendorLabel) vendorLabel = info.vendor;
      } else {
        remaining.push(raw);
      }
    }

    if (removedIds.size === 0) {
      return failureResult("删除供应商失败", "未找到对应的供应商分组");
    }

    doc.models = remaining;
    syncAvailableModelsRemove(doc, removedIds);
    await writeRawModelsDocument(doc);
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      message: `已删除供应商 ${vendorLabel || groupKey}（${removedIds.size} 个模型）`,
      error: null,
      refreshedProviders,
      state: stateFromDocument(doc),
    };
  });
}

export async function toggleModelDisabled(
  id: string,
  disabled: boolean,
  paseo?: PaseoRefreshLike,
): Promise<ProviderMutationResult> {
  const targetId = id.trim();
  if (!targetId) return failureResult("操作失败", "缺少模型 ID");

  return serialize(async () => {
    const doc = await readRawModelsDocument();
    const index = doc.models.findIndex((item) => item.id === targetId);
    if (index < 0) {
      return failureResult("操作失败", `未找到模型：${targetId}`);
    }
    const next: RawModelRecord = { ...doc.models[index] };
    if (disabled) {
      next.disabled = true;
      syncAvailableModelsRemove(doc, new Set([targetId]));
    } else {
      delete next.disabled;
      syncAvailableModelsAdd(doc, targetId);
    }
    doc.models[index] = next;
    await writeRawModelsDocument(doc);
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      message: disabled ? `已停用模型 ${targetId}` : `已启用模型 ${targetId}`,
      error: null,
      refreshedProviders,
      state: stateFromDocument(doc),
    };
  });
}

function resolveEnvPlaceholders(
  input: string,
): { ok: true; value: string } | { ok: false; missingVar: string } {
  let missingVar: string | null = null;
  const resolved = input.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_full, name: string) => {
    const val = process.env[name];
    if (val === undefined || val === "") {
      if (!missingVar) missingVar = name;
      return "";
    }
    return val;
  });
  if (missingVar) return { ok: false, missingVar };
  return { ok: true, value: resolved };
}

function deriveModelListUrls(rawUrl: string): string[] {
  const trimmed = rawUrl.trim();
  if (!trimmed) return [];
  const { base } = splitUrlSuffix(trimmed);
  const cleaned = stripTrailingEndpointSegments(base);
  const candidates: string[] = [];
  if (cleaned) candidates.push(`${cleaned}/models`);
  try {
    const parsed = new URL(trimmed);
    const originV1 = `${parsed.origin}/v1/models`;
    if (!candidates.includes(originV1)) candidates.push(originV1);
  } catch {
    // Keep only the direct candidate if URL parsing fails.
  }
  return candidates;
}

function parseRemoteModelsPayload(payload: unknown): RemoteModelOption[] {
  const rawList = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : isRecord(payload) && Array.isArray(payload.models)
        ? payload.models
        : [];
  const seen = new Set<string>();
  const result: RemoteModelOption[] = [];
  for (const item of rawList) {
    let id = "";
    let ownedBy: string | null = null;
    if (typeof item === "string") {
      id = item.trim();
    } else if (isRecord(item)) {
      if (typeof item.id === "string" && item.id.trim()) id = item.id.trim();
      else if (typeof item.name === "string" && item.name.trim()) id = item.name.trim();
      if (typeof item.owned_by === "string" && item.owned_by.trim()) ownedBy = item.owned_by.trim();
      else if (typeof item.ownedBy === "string" && item.ownedBy.trim()) ownedBy = item.ownedBy.trim();
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push({ id, ownedBy });
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchRemoteModels(input: {
  url: string;
  apiKey?: string;
  sourceModelId?: string;
}): Promise<{
  ok: boolean;
  models: RemoteModelOption[];
  endpoint: string | null;
  latencyMs: number | null;
  message: string;
  error: string | null;
}> {
  const rawUrlInput = input.url.trim();
  const urlErr = validateEndpointUrl(rawUrlInput);
  if (urlErr) {
    return { ok: false, models: [], endpoint: null, latencyMs: null, message: "拉取失败", error: urlErr };
  }

  const resolvedUrlResult = resolveEnvPlaceholders(rawUrlInput);
  if (!resolvedUrlResult.ok) {
    return {
      ok: false,
      models: [],
      endpoint: null,
      latencyMs: null,
      message: "拉取失败",
      error: `URL 引用的环境变量未设置：${resolvedUrlResult.missingVar}`,
    };
  }

  let rawKey: unknown = input.apiKey?.trim() || undefined;
  if (rawKey === undefined && input.sourceModelId?.trim()) {
    try {
      const doc = await readRawModelsDocument();
      const source = doc.models.find((item) => item.id === input.sourceModelId?.trim());
      if (source && source.apiKey !== undefined) {
        rawKey = source.apiKey;
      }
    } catch (error) {
      return {
        ok: false,
        models: [],
        endpoint: null,
        latencyMs: null,
        message: "拉取失败",
        error: errorMessage(error),
      };
    }
  }

  if (isRecord(rawKey)) {
    return {
      ok: false,
      models: [],
      endpoint: null,
      latencyMs: null,
      message: "无法使用已加密的密钥拉取模型",
      error: "当前保存的 API Key 为 CodeBuddy 加密格式，请在输入框临时填写明文 API Key（或 ${ENV_VAR}）后再试",
    };
  }

  let bearerToken = "";
  if (typeof rawKey === "string" && rawKey.trim()) {
    const resolvedKey = resolveEnvPlaceholders(rawKey.trim());
    if (!resolvedKey.ok) {
      return {
        ok: false,
        models: [],
        endpoint: null,
        latencyMs: null,
        message: "拉取失败",
        error: `API Key 引用的环境变量未设置：${resolvedKey.missingVar}`,
      };
    }
    bearerToken = resolvedKey.value;
  }

  const candidates = deriveModelListUrls(resolvedUrlResult.value);
  if (candidates.length === 0) {
    return {
      ok: false,
      models: [],
      endpoint: null,
      latencyMs: null,
      message: "拉取失败",
      error: "无法从接口 URL 推导出 /models 地址",
    };
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  let lastError = "未获取到模型列表";
  let lastEndpoint: string | null = null;

  for (const endpoint of candidates) {
    lastEndpoint = endpoint;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        lastError = `HTTP ${response.status} ${response.statusText || ""}`.trim();
        if (response.status === 401 || response.status === 403) {
          return {
            ok: false,
            models: [],
            endpoint,
            latencyMs,
            message: "鉴权失败",
            error: `接口返回 ${lastError}，请检查 API Key 是否有效`,
          };
        }
        continue;
      }
      const text = await response.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        lastError = "接口返回的不是有效 JSON";
        continue;
      }
      const models = parseRemoteModelsPayload(payload);
      return {
        ok: true,
        models,
        endpoint,
        latencyMs,
        message:
          models.length > 0
            ? `已连接，获取 ${models.length} 个模型（${latencyMs}ms）`
            : `已连接（${latencyMs}ms），但接口未返回模型列表`,
        error: null,
      };
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      lastError =
        name === "AbortError" ? `请求超时（>${FETCH_TIMEOUT_MS / 1000}s）` : errorMessage(error);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    models: [],
    endpoint: lastEndpoint,
    latencyMs: null,
    message: "连接或拉取失败",
    error: lastError,
  };
}

export async function refreshProviderCatalog(paseo?: PaseoRefreshLike): Promise<{
  ok: boolean;
  refreshedProviders: string[];
  message: string;
  error: string | null;
}> {
  try {
    const refreshedProviders = await refreshPaseoCatalog(paseo);
    return {
      ok: true,
      refreshedProviders,
      message:
        refreshedProviders.length > 0
          ? `已刷新模型目录：${refreshedProviders.join(", ")}`
          : "已重新读取本地 models.json",
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      refreshedProviders: [],
      message: "刷新模型目录失败",
      error: errorMessage(error),
    };
  }
}
