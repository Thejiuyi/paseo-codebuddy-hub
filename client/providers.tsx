import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  PROVIDER_PRESETS,
  addProviderModelsRpc,
  deleteCustomModelRpc,
  deleteProviderGroupRpc,
  fetchRemoteModelsRpc,
  listProvidersRpc,
  refreshProviderCatalogRpc,
  saveCustomModelRpc,
  toggleModelDisabledRpc,
  updateProviderGroupRpc,
  type ApiKeyMode,
  type CustomModelInfo,
  type CustomModelProtocol,
  type ProviderGroupInfo,
  type ProviderPreset,
  type ProvidersState,
  type RemoteModelOption,
} from "../shared/providers";
import { messages } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];
type TranslateFn = ReturnType<typeof useTranslation<typeof messages.resources.en>>["t"];

function getProtocolOptions(
  t: TranslateFn,
): readonly { value: CustomModelProtocol; label: string; hint: string }[] {
  return [
    {
      value: "openai-completions",
      label: t("providers.protocolOpenaiLabel"),
      hint: t("providers.protocolOpenaiHint"),
    },
    {
      value: "openai-responses",
      label: t("providers.protocolResponsesLabel"),
      hint: t("providers.protocolResponsesHint"),
    },
    {
      value: "custom-url",
      label: t("providers.protocolCustomLabel"),
      hint: t("providers.protocolCustomHint"),
    },
  ];
}

function protocolLabel(protocol: CustomModelProtocol, t: TranslateFn): string {
  if (protocol === "openai-completions") return t("providers.protocolOpenaiLabel");
  if (protocol === "openai-responses") return t("providers.protocolResponsesLabel");
  return t("providers.protocolCustomLabel");
}

function presetLabel(preset: ProviderPreset, t: TranslateFn): string {
  if (preset.id === "zhipu") return t("providers.presetZhipu");
  if (preset.id === "siliconflow") return t("providers.presetSiliconflow");
  if (preset.id === "ollama") return t("providers.presetOllama");
  if (preset.id === "custom") return t("providers.presetCustom");
  return preset.label;
}

function presetApiKeyPlaceholder(preset: ProviderPreset, t: TranslateFn): string {
  if (preset.id === "ollama") return t("providers.presetPlaceholderOllama");
  return preset.apiKeyPlaceholder.replace(" or ", t("providers.orWord"));
}

const INPUT_TOKEN_PRESETS = ["128000", "256000", "1000000"] as const;
const OUTPUT_TOKEN_PRESETS = ["16384", "32768", "65536", "128000"] as const;
const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]+$/;
const URL_PREFIX_RE = /^(?:https?:\/\/|\$\{[A-Za-z_][A-Za-z0-9_]*\})/i;

function formatTokenCount(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  if (num >= 1_000_000 && num % 1_000_000 === 0) return `${num / 1_000_000}M`;
  if (num >= 1000 && num % 1000 === 0) return `${num / 1000}k`;
  if (num >= 1024 && num % 1024 === 0) return `${num / 1024}k`;
  return String(num);
}

function parseOptionalInt(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: null };
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1) return { ok: false };
  return { ok: true, value: num };
}

function parseOptionalFloat(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: null };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 2) return { ok: false };
  return { ok: true, value: num };
}

function parseModelIds(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\s,，;；]+/)) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function ActionButton({
  label,
  icon,
  colors,
  onPress,
  disabled,
  busy,
  tone = "default",
  compact,
}: {
  label: string;
  icon?: string;
  colors: Colors;
  onPress(): void;
  disabled?: boolean;
  busy?: boolean;
  tone?: "default" | "accent" | "danger";
  compact?: boolean;
}) {
  const { t } = useTranslation(messages);
  const background = tone === "accent" ? colors.accent : colors.surface1;
  const borderColor = tone === "danger" ? colors.statusDanger : colors.border;
  const textColor =
    tone === "accent"
      ? colors.accentForeground
      : tone === "danger"
        ? colors.statusDanger
        : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled || busy}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        paddingHorizontal: compact ? 9 : 12,
        paddingVertical: compact ? 5 : 8,
        borderRadius: 9,
        backgroundColor: background,
        borderWidth: tone === "accent" ? 0 : 1,
        borderColor,
        opacity: disabled || busy ? 0.55 : 1,
      }}
    >
      {icon ? <Icon name={icon} size={compact ? 12 : 13} color={textColor} /> : null}
      <Text style={{ color: textColor, fontSize: compact ? 11 : 13, fontWeight: "600" }}>
        {busy ? t("common.busy") : label}
      </Text>
    </Pressable>
  );
}

function BadgePill({
  label,
  colors,
  tone = "muted",
  icon,
}: {
  label: string;
  colors: Colors;
  tone?: "muted" | "success" | "warning" | "danger" | "accent";
  icon?: string;
}) {
  const textColor =
    tone === "success"
      ? colors.statusSuccess
      : tone === "warning"
        ? colors.statusWarning
        : tone === "danger"
          ? colors.statusDanger
          : tone === "accent"
            ? colors.accent
            : colors.foregroundMuted;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
      }}
    >
      {icon ? <Icon name={icon} size={10} color={textColor} /> : null}
      <Text style={{ color: textColor, fontSize: 11, fontWeight: "500" }}>{label}</Text>
    </View>
  );
}

function ApiKeyBadge({
  hasApiKey,
  mode,
  preview,
  colors,
}: {
  hasApiKey: boolean;
  mode: ApiKeyMode;
  preview: string | null;
  colors: Colors;
}) {
  const { t } = useTranslation(messages);
  if (!hasApiKey || mode === "none") {
    return <BadgePill label={t("providers.keyNone")} colors={colors} icon="KeyRound" tone="muted" />;
  }
  if (mode === "encrypted") {
    return <BadgePill label={t("providers.keyEncrypted")} colors={colors} icon="Lock" tone="success" />;
  }
  if (mode === "env") {
    return <BadgePill label={preview || t("providers.keyEnv")} colors={colors} icon="KeyRound" tone="accent" />;
  }
  return <BadgePill label={preview || t("providers.keyConfigured")} colors={colors} icon="KeyRound" tone="success" />;
}

function SelectChip({
  label,
  selected,
  colors,
  onPress,
  disabled,
}: {
  label: string;
  selected: boolean;
  colors: Colors;
  onPress(): void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        backgroundColor: selected ? colors.accent : colors.surface0,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.border,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <Text
        style={{
          color: selected ? colors.accentForeground : colors.foreground,
          fontSize: 12,
          fontWeight: selected ? "600" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function FieldLabel({
  label,
  hint,
  required,
  colors,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  colors: Colors;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
      <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
        {label}
        {required ? " *" : ""}
      </Text>
      {hint ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{hint}</Text>
      ) : null}
    </View>
  );
}

function StyledInput({
  value,
  onChangeText,
  placeholder,
  colors,
  secureTextEntry,
  editable = true,
  multiline = false,
  keyboardType,
}: {
  value: string;
  onChangeText(text: string): void;
  placeholder?: string;
  colors: Colors;
  secureTextEntry?: boolean;
  editable?: boolean;
  multiline?: boolean;
  keyboardType?: "default" | "numeric" | "url";
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.foregroundMuted}
      secureTextEntry={secureTextEntry}
      editable={editable}
      multiline={multiline}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={keyboardType}
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 9,
        paddingHorizontal: 11,
        paddingVertical: 8,
        minHeight: multiline ? 64 : 36,
        backgroundColor: colors.surface0,
        color: colors.foreground,
        fontSize: 13,
        textAlignVertical: multiline ? "top" : "center",
        opacity: editable ? 1 : 0.6,
      }}
    />
  );
}

interface AddProviderFormState {
  presetId: string;
  vendor: string;
  url: string;
  protocol: CustomModelProtocol;
  apiKey: string;
  apiKeyPlaceholder: string;
  selectedModelIds: string[];
  manualModelText: string;
  maxInputTokens: string;
  maxOutputTokens: string;
  supportsToolCall: boolean;
  supportsImages: boolean;
  supportsReasoning: boolean;
}

function initialAddProviderForm(preset?: ProviderPreset): AddProviderFormState {
  const chosen = preset ?? PROVIDER_PRESETS[2]; // DeepSeek default
  return {
    presetId: chosen.id,
    vendor: chosen.vendor,
    url: chosen.url,
    protocol: chosen.protocol,
    apiKey: "",
    apiKeyPlaceholder: chosen.apiKeyPlaceholder,
    selectedModelIds: [],
    manualModelText: "",
    maxInputTokens: "128000",
    maxOutputTokens: "16384",
    supportsToolCall: true,
    supportsImages: false,
    supportsReasoning: false,
  };
}

interface EditGroupFormState {
  groupKey: string;
  vendor: string;
  url: string;
  protocol: CustomModelProtocol;
  apiKey: string;
  clearApiKey: boolean;
  hasExistingKey: boolean;
  existingKeyPreview: string | null;
  modelCount: number;
}

interface SingleModelFormState {
  mode: "add" | "edit";
  previousId?: string;
  inheritApiKeyFromModelId?: string;
  hasExistingKey: boolean;
  existingKeyPreview: string | null;
  id: string;
  name: string;
  vendor: string;
  url: string;
  protocol: CustomModelProtocol;
  apiKey: string;
  clearApiKey: boolean;
  maxInputTokens: string;
  maxOutputTokens: string;
  temperature: string;
  supportsToolCall: boolean;
  supportsImages: boolean;
  supportsReasoning: boolean;
  disabled: boolean;
}

type DeleteTarget =
  | { kind: "model"; model: CustomModelInfo }
  | { kind: "group"; group: ProviderGroupInfo };

export function ProvidersSection({
  theme,
  layout,
}: Pick<PluginScreenProps, "theme" | "layout">) {
  const colors = theme.colors;
  const toast = useToast();
  const { t } = useTranslation(messages);
  const protocolOptions = useMemo(() => getProtocolOptions(t), [t]);

  const callList = useRpc(listProvidersRpc);
  const callAddProvider = useRpc(addProviderModelsRpc);
  const callUpdateGroup = useRpc(updateProviderGroupRpc);
  const callSaveModel = useRpc(saveCustomModelRpc);
  const callDeleteModel = useRpc(deleteCustomModelRpc);
  const callDeleteGroup = useRpc(deleteProviderGroupRpc);
  const callToggleDisabled = useRpc(toggleModelDisabledRpc);
  const callFetchRemote = useRpc(fetchRemoteModelsRpc);
  const callRefreshCatalog = useRpc(refreshProviderCatalogRpc);

  const [state, setState] = useState<ProvidersState | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Add Provider modal
  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState<AddProviderFormState>(() => initialAddProviderForm());
  const [addShowKey, setAddShowKey] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addSaving, setAddSaving] = useState(false);
  const [remoteFetching, setRemoteFetching] = useState(false);
  const [remoteInfo, setRemoteInfo] = useState<{
    ok: boolean;
    message: string;
    error: string | null;
    models: RemoteModelOption[];
  } | null>(null);
  const [remoteFilter, setRemoteFilter] = useState("");

  // Edit Group modal
  const [editGroup, setEditGroup] = useState<EditGroupFormState | null>(null);
  const [editGroupShowKey, setEditGroupShowKey] = useState(false);
  const [editGroupError, setEditGroupError] = useState<string | null>(null);
  const [editGroupSaving, setEditGroupSaving] = useState(false);

  // Add/Edit single model modal
  const [modelForm, setModelForm] = useState<SingleModelFormState | null>(null);
  const [modelShowKey, setModelShowKey] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelSaving, setModelSaving] = useState(false);
  const [modelRemoteFetching, setModelRemoteFetching] = useState(false);
  const [modelRemoteOptions, setModelRemoteOptions] = useState<RemoteModelOption[]>([]);
  const [modelRemoteMsg, setModelRemoteMsg] = useState<string | null>(null);

  // Confirm delete modal
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadState = useCallback(async () => {
    setLoading(true);
    setBannerError(null);
    try {
      const next = await callList({});
      setState(next);
      if (!next.ok && next.error) {
        setBannerError(next.error);
      }
    } catch (error) {
      setBannerError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [callList]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleRefreshCatalog = async () => {
    setRefreshing(true);
    setBannerError(null);
    try {
      const res = await callRefreshCatalog({});
      const next = await callList({});
      setState(next);
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
      } else {
        setBannerError(res.error || res.message);
        toast.error(res.error || res.message);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBannerError(msg);
      toast.error(msg);
    } finally {
      setRefreshing(false);
    }
  };

  const openAddProvider = (preset?: ProviderPreset) => {
    setAddForm(initialAddProviderForm(preset));
    setAddShowKey(false);
    setAddError(null);
    setRemoteInfo(null);
    setRemoteFilter("");
    setAddOpen(true);
  };

  const applyPreset = (preset: ProviderPreset) => {
    setAddForm((prev) => ({
      ...prev,
      presetId: preset.id,
      vendor: preset.vendor,
      url: preset.url,
      protocol: preset.protocol,
      apiKeyPlaceholder: preset.apiKeyPlaceholder,
      selectedModelIds: [],
      manualModelText: "",
    }));
    setRemoteInfo(null);
    setRemoteFilter("");
    setAddError(null);
  };

  const toggleSelectedModelId = (id: string) => {
    setAddForm((prev) => {
      const exists = prev.selectedModelIds.includes(id);
      return {
        ...prev,
        selectedModelIds: exists
          ? prev.selectedModelIds.filter((item) => item !== id)
          : [...prev.selectedModelIds, id],
      };
    });
  };

  const commitManualModelIds = () => {
    const parsed = parseModelIds(addForm.manualModelText);
    if (parsed.length === 0) return;
    setAddForm((prev) => {
      const merged = [...prev.selectedModelIds];
      for (const id of parsed) {
        if (!merged.includes(id)) merged.push(id);
      }
      return { ...prev, selectedModelIds: merged, manualModelText: "" };
    });
  };

  const handleFetchRemoteForAdd = async () => {
    const url = addForm.url.trim();
    if (!url || !URL_PREFIX_RE.test(url)) {
      setAddError(t("providers.errUrlRequired"));
      return;
    }
    setAddError(null);
    setRemoteFetching(true);
    try {
      const res = await callFetchRemote({
        url,
        apiKey: addForm.apiKey.trim() || undefined,
      });
      setRemoteInfo({
        ok: res.ok,
        message: res.message,
        error: res.error,
        models: res.models,
      });
      if (!res.ok) {
        toast.error(res.error || res.message);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setRemoteInfo({ ok: false, message: t("providers.fetchFailed"), error: msg, models: [] });
    } finally {
      setRemoteFetching(false);
    }
  };

  const handleSaveAddProvider = async () => {
    const vendor = addForm.vendor.trim() || "Custom";
    const url = addForm.url.trim();
    if (!url || !URL_PREFIX_RE.test(url)) {
      setAddError(t("providers.errUrlRequired"));
      return;
    }
    const maxIn = parseOptionalInt(addForm.maxInputTokens);
    if (!maxIn.ok) {
      setAddError(t("providers.errMaxInput"));
      return;
    }
    const maxOut = parseOptionalInt(addForm.maxOutputTokens);
    if (!maxOut.ok) {
      setAddError(t("providers.errMaxOutput"));
      return;
    }
    const combinedIds = [...addForm.selectedModelIds];
    for (const id of parseModelIds(addForm.manualModelText)) {
      if (!combinedIds.includes(id)) combinedIds.push(id);
    }
    if (combinedIds.length === 0) {
      setAddError(t("providers.errModelIdsRequired"));
      return;
    }
    const invalidId = combinedIds.find((id) => !MODEL_ID_RE.test(id));
    if (invalidId) {
      setAddError(t("providers.errModelIdInvalidNamed", { id: invalidId }));
      return;
    }

    setAddSaving(true);
    setAddError(null);
    try {
      const res = await callAddProvider({
        vendor,
        url,
        protocol: addForm.protocol,
        apiKey: addForm.apiKey.trim() || undefined,
        models: combinedIds.map((id) => ({
          id,
          name: id,
          maxInputTokens: maxIn.value,
          maxOutputTokens: maxOut.value,
          temperature: null,
          supportsToolCall: addForm.supportsToolCall,
          supportsImages: addForm.supportsImages,
          supportsReasoning: addForm.supportsReasoning,
        })),
      });
      setState(res.state);
      if (!res.ok) {
        setAddError(res.error || res.message);
        return;
      }
      setAddOpen(false);
      toast.show(res.message, { variant: "success" });
    } catch (error) {
      setAddError(error instanceof Error ? error.message : String(error));
    } finally {
      setAddSaving(false);
    }
  };

  const openEditGroup = (group: ProviderGroupInfo) => {
    setEditGroup({
      groupKey: group.groupKey,
      vendor: group.vendor,
      url: group.url,
      protocol: group.protocol,
      apiKey: "",
      clearApiKey: false,
      hasExistingKey: group.hasApiKey,
      existingKeyPreview: group.apiKeyPreview,
      modelCount: group.totalCount,
    });
    setEditGroupShowKey(false);
    setEditGroupError(null);
  };

  const handleSaveEditGroup = async () => {
    if (!editGroup) return;
    const url = editGroup.url.trim();
    if (!url || !URL_PREFIX_RE.test(url)) {
      setEditGroupError(t("providers.errUrlRequired"));
      return;
    }
    setEditGroupSaving(true);
    setEditGroupError(null);
    try {
      const res = await callUpdateGroup({
        groupKey: editGroup.groupKey,
        vendor: editGroup.vendor.trim() || "Custom",
        url,
        protocol: editGroup.protocol,
        apiKey: editGroup.apiKey.trim() || undefined,
        clearApiKey: editGroup.clearApiKey,
      });
      setState(res.state);
      if (!res.ok) {
        setEditGroupError(res.error || res.message);
        return;
      }
      setEditGroup(null);
      toast.show(res.message, { variant: "success" });
    } catch (error) {
      setEditGroupError(error instanceof Error ? error.message : String(error));
    } finally {
      setEditGroupSaving(false);
    }
  };

  const openAddModelToGroup = (group: ProviderGroupInfo) => {
    const keyedSibling = group.models.find((item) => item.hasApiKey) ?? group.models[0];
    setModelForm({
      mode: "add",
      inheritApiKeyFromModelId: keyedSibling?.hasApiKey ? keyedSibling.id : undefined,
      hasExistingKey: group.hasApiKey,
      existingKeyPreview: group.apiKeyPreview,
      id: "",
      name: "",
      vendor: group.vendor,
      url: group.url,
      protocol: group.protocol,
      apiKey: "",
      clearApiKey: false,
      maxInputTokens: keyedSibling?.maxInputTokens ? String(keyedSibling.maxInputTokens) : "128000",
      maxOutputTokens: keyedSibling?.maxOutputTokens ? String(keyedSibling.maxOutputTokens) : "16384",
      temperature: "",
      supportsToolCall: true,
      supportsImages: false,
      supportsReasoning: false,
      disabled: false,
    });
    setModelShowKey(false);
    setModelError(null);
    setModelRemoteOptions([]);
    setModelRemoteMsg(null);
  };

  const openEditModel = (model: CustomModelInfo) => {
    setModelForm({
      mode: "edit",
      previousId: model.id,
      hasExistingKey: model.hasApiKey,
      existingKeyPreview: model.apiKeyPreview,
      id: model.id,
      name: model.name,
      vendor: model.vendor,
      url: model.url,
      protocol: model.protocol,
      apiKey: "",
      clearApiKey: false,
      maxInputTokens: model.maxInputTokens === null ? "" : String(model.maxInputTokens),
      maxOutputTokens: model.maxOutputTokens === null ? "" : String(model.maxOutputTokens),
      temperature: model.temperature === null ? "" : String(model.temperature),
      supportsToolCall: model.supportsToolCall,
      supportsImages: model.supportsImages,
      supportsReasoning: model.supportsReasoning,
      disabled: model.disabled,
    });
    setModelShowKey(false);
    setModelError(null);
    setModelRemoteOptions([]);
    setModelRemoteMsg(null);
  };

  const handleFetchRemoteForModel = async () => {
    if (!modelForm) return;
    const url = modelForm.url.trim();
    if (!url || !URL_PREFIX_RE.test(url)) {
      setModelError(t("providers.errUrlShort"));
      return;
    }
    setModelError(null);
    setModelRemoteFetching(true);
    setModelRemoteMsg(null);
    try {
      const res = await callFetchRemote({
        url,
        apiKey: modelForm.apiKey.trim() || undefined,
        sourceModelId:
          modelForm.mode === "edit" ? modelForm.previousId : modelForm.inheritApiKeyFromModelId,
      });
      if (res.ok) {
        setModelRemoteOptions(res.models);
        setModelRemoteMsg(res.message);
      } else {
        setModelRemoteOptions([]);
        setModelRemoteMsg(null);
        setModelError(res.error || res.message);
      }
    } catch (error) {
      setModelError(error instanceof Error ? error.message : String(error));
    } finally {
      setModelRemoteFetching(false);
    }
  };

  const handleSaveModel = async () => {
    if (!modelForm) return;
    const id = modelForm.id.trim();
    const url = modelForm.url.trim();
    if (!id) {
      setModelError(t("providers.errModelIdRequired"));
      return;
    }
    if (!MODEL_ID_RE.test(id)) {
      setModelError(t("providers.errModelIdInvalid"));
      return;
    }
    if (!url || !URL_PREFIX_RE.test(url)) {
      setModelError(t("providers.errUrlRequired"));
      return;
    }
    const maxIn = parseOptionalInt(modelForm.maxInputTokens);
    if (!maxIn.ok) {
      setModelError(t("providers.errMaxInput"));
      return;
    }
    const maxOut = parseOptionalInt(modelForm.maxOutputTokens);
    if (!maxOut.ok) {
      setModelError(t("providers.errMaxOutput"));
      return;
    }
    const temp = parseOptionalFloat(modelForm.temperature);
    if (!temp.ok) {
      setModelError(t("providers.errTemperature"));
      return;
    }

    setModelSaving(true);
    setModelError(null);
    try {
      const res = await callSaveModel({
        previousId: modelForm.mode === "edit" ? modelForm.previousId : undefined,
        model: {
          id,
          name: modelForm.name.trim() || id,
          vendor: modelForm.vendor.trim() || "Custom",
          url,
          protocol: modelForm.protocol,
          apiKey: modelForm.apiKey.trim() || undefined,
          clearApiKey: modelForm.clearApiKey,
          inheritApiKeyFromModelId:
            modelForm.mode === "add" ? modelForm.inheritApiKeyFromModelId : undefined,
          maxInputTokens: maxIn.value,
          maxOutputTokens: maxOut.value,
          temperature: temp.value,
          supportsToolCall: modelForm.supportsToolCall,
          supportsImages: modelForm.supportsImages,
          supportsReasoning: modelForm.supportsReasoning,
          disabled: modelForm.disabled,
        },
      });
      setState(res.state);
      if (!res.ok) {
        setModelError(res.error || res.message);
        return;
      }
      setModelForm(null);
      toast.show(res.message, { variant: "success" });
    } catch (error) {
      setModelError(error instanceof Error ? error.message : String(error));
    } finally {
      setModelSaving(false);
    }
  };

  const handleToggleDisabled = async (model: CustomModelInfo) => {
    setBusyKey(`toggle:${model.id}`);
    setBannerError(null);
    try {
      const res = await callToggleDisabled({ id: model.id, disabled: !model.disabled });
      setState(res.state);
      if (!res.ok) {
        setBannerError(res.error || res.message);
        toast.error(res.error || res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBannerError(msg);
      toast.error(msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setBannerError(null);
    try {
      const res =
        deleteTarget.kind === "model"
          ? await callDeleteModel({ id: deleteTarget.model.id })
          : await callDeleteGroup({ groupKey: deleteTarget.group.groupKey });
      setState(res.state);
      setDeleteTarget(null);
      if (!res.ok) {
        setBannerError(res.error || res.message);
        toast.error(res.error || res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBannerError(msg);
      toast.error(msg);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const activePreset = useMemo(
    () => PROVIDER_PRESETS.find((item) => item.id === addForm.presetId),
    [addForm.presetId],
  );

  const filteredRemoteModels = useMemo(() => {
    const list = remoteInfo?.models ?? [];
    const keyword = remoteFilter.trim().toLowerCase();
    if (!keyword) return list;
    return list.filter(
      (item) =>
        item.id.toLowerCase().includes(keyword) ||
        (item.ownedBy && item.ownedBy.toLowerCase().includes(keyword)),
    );
  }, [remoteInfo, remoteFilter]);

  const groups = state?.groups ?? [];

  return (
    <View style={{ gap: 14 }}>
      {/* Top toolbar card */}
      <View
        style={{
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          borderRadius: 14,
          padding: layout.compact ? 12 : 14,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: layout.compact ? "column" : "row",
            alignItems: layout.compact ? "stretch" : "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Text
                style={{
                  color: colors.foreground,
                  fontSize: theme.fontSize?.base ?? 14,
                  fontWeight: "600",
                }}
              >
                {t("providers.title")}
              </Text>
              <BadgePill label={t("providers.groupCount", { count: groups.length })} colors={colors} />
              <BadgePill
                label={t("providers.enabledCount", {
                  enabled: state?.enabledModels ?? 0,
                  total: state?.totalModels ?? 0,
                })}
                colors={colors}
                tone={(state?.enabledModels ?? 0) > 0 ? "success" : "muted"}
              />
            </View>
            <Text
              style={{
                color: colors.foregroundMuted,
                fontSize: theme.fontSize?.sm ?? 12,
                lineHeight: 17,
              }}
            >
              {t("providers.description")}
            </Text>
            <Text
              style={{ color: colors.foregroundMuted, fontSize: 11 }}
              numberOfLines={1}
            >
              {state?.path || "~/.codebuddy/models.json"}
            </Text>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ActionButton
              label={t("providers.addProvider")}
              icon="Plus"
              tone="accent"
              colors={colors}
              onPress={() => openAddProvider()}
            />
            <ActionButton
              label={t("providers.refreshCatalog")}
              icon="RefreshCw"
              colors={colors}
              busy={refreshing}
              onPress={() => void handleRefreshCatalog()}
            />
          </View>
        </View>
      </View>

      {bannerError ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.statusDanger,
            backgroundColor: colors.surface1,
            borderRadius: 12,
            padding: 12,
            gap: 4,
          }}
        >
          <Text style={{ color: colors.statusDanger, fontSize: 13, fontWeight: "600" }}>
            {t("providers.errorTitle")}
          </Text>
          <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
            {bannerError}
          </Text>
        </View>
      ) : null}

      {loading && !state ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            borderRadius: 14,
            padding: 20,
            alignItems: "center",
          }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{t("providers.loading")}</Text>
        </View>
      ) : null}

      {!loading && groups.length === 0 ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            borderRadius: 14,
            padding: layout.compact ? 14 : 18,
            gap: 12,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="Server" size={18} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
              {t("providers.emptyTitle")}
            </Text>
          </View>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {t("providers.emptyDescription")}
          </Text>
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {t("providers.emptyPresets")}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {PROVIDER_PRESETS.map((preset) => (
                <Pressable
                  key={preset.id}
                  accessibilityRole="button"
                  accessibilityLabel={t("providers.usePresetAria", { name: presetLabel(preset, t) })}
                  onPress={() => openAddProvider(preset)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 11,
                    paddingVertical: 7,
                    borderRadius: 9,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                  }}
                >
                  <Icon name="Plus" size={12} color={colors.foreground} />
                  <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>
                    {presetLabel(preset, t)}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        </View>
      ) : null}

      {/* Provider cards */}
      {groups.map((group) => (
        <View
          key={group.groupKey}
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            borderRadius: 14,
            padding: layout.compact ? 12 : 14,
            gap: 10,
          }}
        >
          {/* Provider header */}
          <View
            style={{
              flexDirection: layout.compact ? "column" : "row",
              alignItems: layout.compact ? "stretch" : "flex-start",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <Icon name="Server" size={15} color={colors.foreground} />
                <Text
                  style={{
                    color: colors.foreground,
                    fontSize: theme.fontSize?.base ?? 14,
                    fontWeight: "600",
                  }}
                >
                  {group.vendor}
                </Text>
                <BadgePill label={protocolLabel(group.protocol, t)} colors={colors} tone="accent" />
                <BadgePill
                  label={t("providers.enabledCount", {
                    enabled: group.enabledCount,
                    total: group.totalCount,
                  })}
                  colors={colors}
                  tone={group.enabledCount > 0 ? "success" : "warning"}
                />
                <ApiKeyBadge
                  hasApiKey={group.hasApiKey}
                  mode={group.apiKeyMode}
                  preview={group.apiKeyPreview}
                  colors={colors}
                />
              </View>
              <Text
                style={{ color: colors.foregroundMuted, fontSize: 12 }}
                numberOfLines={1}
              >
                {group.displayUrl || group.url}
              </Text>
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <ActionButton
                label={t("providers.addModel")}
                icon="Plus"
                compact
                colors={colors}
                onPress={() => openAddModelToGroup(group)}
              />
              <ActionButton
                label={t("providers.editProvider")}
                icon="Pencil"
                compact
                colors={colors}
                onPress={() => openEditGroup(group)}
              />
              <ActionButton
                label={t("providers.deleteProvider")}
                icon="Trash2"
                compact
                tone="danger"
                colors={colors}
                onPress={() => setDeleteTarget({ kind: "group", group })}
              />
            </View>
          </View>

          {/* Models list */}
          <View style={{ gap: 8 }}>
            {group.models.map((model) => {
              const toggleBusy = busyKey === `toggle:${model.id}`;
              return (
                <View
                  key={model.id}
                  style={{
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                    borderRadius: 10,
                    paddingHorizontal: 11,
                    paddingVertical: 9,
                    flexDirection: layout.compact ? "column" : "row",
                    alignItems: layout.compact ? "stretch" : "center",
                    justifyContent: "space-between",
                    gap: 8,
                    opacity: model.disabled ? 0.72 : 1,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 160, gap: 4 }}>
                    <View
                      style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}
                    >
                      <Text
                        style={{
                          color: model.disabled ? colors.foregroundMuted : colors.foreground,
                          fontSize: 13,
                          fontWeight: "600",
                        }}
                      >
                        {model.name}
                      </Text>
                      {model.name !== model.id ? (
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                          {model.id}
                        </Text>
                      ) : null}
                      {model.disabled ? (
                        <BadgePill label={t("providers.disabledBadge")} colors={colors} tone="warning" />
                      ) : null}
                    </View>

                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      {model.maxInputTokens !== null || model.maxOutputTokens !== null ? (
                        <BadgePill
                          label={`${formatTokenCount(model.maxInputTokens)} / ${formatTokenCount(model.maxOutputTokens)}`}
                          colors={colors}
                        />
                      ) : null}
                      {model.supportsToolCall ? (
                        <BadgePill label={t("providers.capTool")} colors={colors} tone="muted" />
                      ) : null}
                      {model.supportsImages ? (
                        <BadgePill label={t("providers.capVision")} colors={colors} tone="accent" />
                      ) : null}
                      {model.supportsReasoning ? (
                        <BadgePill label={t("providers.capReasoning")} colors={colors} tone="accent" />
                      ) : null}
                      {model.temperature !== null ? (
                        <BadgePill label={`Temp ${model.temperature}`} colors={colors} />
                      ) : null}
                    </View>
                  </View>

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <ActionButton
                      label={model.disabled ? t("providers.enable") : t("providers.disable")}
                      icon={model.disabled ? "Power" : "Ban"}
                      compact
                      busy={toggleBusy}
                      colors={colors}
                      onPress={() => void handleToggleDisabled(model)}
                    />
                    <ActionButton
                      label={t("common.edit")}
                      icon="Pencil"
                      compact
                      colors={colors}
                      onPress={() => openEditModel(model)}
                    />
                    <ActionButton
                      label={t("common.delete")}
                      icon="Trash2"
                      compact
                      tone="danger"
                      colors={colors}
                      onPress={() => setDeleteTarget({ kind: "model", model })}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      ))}

      {/* Modal 1: Add Provider */}
      <Modal
        title={t("providers.addProviderTitle")}
        open={addOpen}
        onOpenChange={(open) => {
          if (!addSaving) setAddOpen(open);
        }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            {/* Presets */}
            <View style={{ gap: 6 }}>
              <FieldLabel label={t("providers.presets")} colors={colors} />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {PROVIDER_PRESETS.map((preset) => (
                  <SelectChip
                    key={preset.id}
                    label={presetLabel(preset, t)}
                    selected={addForm.presetId === preset.id}
                    colors={colors}
                    disabled={addSaving}
                    onPress={() => applyPreset(preset)}
                  />
                ))}
              </View>
            </View>

            {/* Vendor */}
            <View style={{ gap: 6 }}>
              <FieldLabel
                label={t("providers.vendorLabel")}
                hint={t("providers.vendorHint")}
                colors={colors}
              />
              <StyledInput
                value={addForm.vendor}
                onChangeText={(vendor) => setAddForm((prev) => ({ ...prev, vendor }))}
                placeholder={t("providers.vendorPlaceholder")}
                colors={colors}
                editable={!addSaving}
              />
            </View>

            {/* Protocol */}
            <View style={{ gap: 6 }}>
              <FieldLabel label={t("providers.protocolLabel")} colors={colors} />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {protocolOptions.map((opt) => (
                  <SelectChip
                    key={opt.value}
                    label={opt.label}
                    selected={addForm.protocol === opt.value}
                    colors={colors}
                    disabled={addSaving}
                    onPress={() => setAddForm((prev) => ({ ...prev, protocol: opt.value }))}
                  />
                ))}
              </View>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                {protocolOptions.find((item) => item.value === addForm.protocol)?.hint}
              </Text>
            </View>

            {/* URL */}
            <View style={{ gap: 6 }}>
              <FieldLabel label={t("providers.urlLabel")} required colors={colors} />
              <StyledInput
                value={addForm.url}
                onChangeText={(url) => setAddForm((prev) => ({ ...prev, url }))}
                placeholder={t("providers.urlPlaceholder")}
                colors={colors}
                editable={!addSaving}
                keyboardType="url"
              />
            </View>

            {/* API Key */}
            <View style={{ gap: 6 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <FieldLabel label="API Key" hint={t("providers.apiKeyEnvHint")} colors={colors} />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setAddShowKey((v) => !v)}
                >
                  <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
                    {addShowKey ? t("common.hide") : t("common.show")}
                  </Text>
                </Pressable>
              </View>
              <StyledInput
                value={addForm.apiKey}
                onChangeText={(apiKey) => setAddForm((prev) => ({ ...prev, apiKey }))}
                placeholder={
                  activePreset
                    ? presetApiKeyPlaceholder(activePreset, t)
                    : addForm.apiKeyPlaceholder.replace(" or ", t("providers.orWord"))
                }
                colors={colors}
                secureTextEntry={!addShowKey}
                editable={!addSaving}
              />
            </View>

            {/* Test & fetch models */}
            <View
              style={{
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 10,
                padding: 11,
                gap: 8,
                backgroundColor: colors.surface1,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("providers.remoteDiscovery")}
                </Text>
                <ActionButton
                  label={t("providers.fetchRemoteModels")}
                  icon="RefreshCw"
                  compact
                  busy={remoteFetching}
                  colors={colors}
                  onPress={() => void handleFetchRemoteForAdd()}
                />
              </View>

              {remoteInfo ? (
                <Text
                  style={{
                    color: remoteInfo.ok ? colors.statusSuccess : colors.statusDanger,
                    fontSize: 12,
                  }}
                >
                  {remoteInfo.ok ? remoteInfo.message : remoteInfo.error || remoteInfo.message}
                </Text>
              ) : null}

              {remoteInfo?.ok && remoteInfo.models.length > 0 ? (
                <View style={{ gap: 8 }}>
                  {remoteInfo.models.length > 12 ? (
                    <StyledInput
                      value={remoteFilter}
                      onChangeText={setRemoteFilter}
                      placeholder={t("providers.filterModelsPlaceholder", {
                        count: remoteInfo.models.length,
                      })}
                      colors={colors}
                    />
                  ) : null}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {filteredRemoteModels.slice(0, 60).map((item) => {
                      const selected = addForm.selectedModelIds.includes(item.id);
                      return (
                        <SelectChip
                          key={item.id}
                          label={item.id}
                          selected={selected}
                          colors={colors}
                          onPress={() => toggleSelectedModelId(item.id)}
                        />
                      );
                    })}
                  </View>
                  {filteredRemoteModels.length > 60 ? (
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                      {t("providers.remoteTruncated")}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>

            {/* Manual models */}
            <View style={{ gap: 6 }}>
              <FieldLabel
                label={t("providers.modelIdsLabel")}
                required
                hint={t("providers.modelIdsHint")}
                colors={colors}
              />
              {activePreset && activePreset.sampleModels.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {activePreset.sampleModels.map((sample) => (
                    <SelectChip
                      key={sample}
                      label={sample}
                      selected={addForm.selectedModelIds.includes(sample)}
                      colors={colors}
                      onPress={() => toggleSelectedModelId(sample)}
                    />
                  ))}
                </View>
              ) : null}

              <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                <View style={{ flex: 1 }}>
                  <StyledInput
                    value={addForm.manualModelText}
                    onChangeText={(manualModelText) =>
                      setAddForm((prev) => ({ ...prev, manualModelText }))
                    }
                    placeholder={t("providers.modelIdsPlaceholder")}
                    colors={colors}
                    editable={!addSaving}
                    multiline
                  />
                </View>
                <ActionButton
                  label={t("providers.addToList")}
                  compact
                  colors={colors}
                  disabled={!addForm.manualModelText.trim() || addSaving}
                  onPress={commitManualModelIds}
                />
              </View>

              {addForm.selectedModelIds.length > 0 ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                    {t("providers.selectedModels", { count: addForm.selectedModelIds.length })}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {addForm.selectedModelIds.map((id) => (
                      <SelectChip
                        key={id}
                        label={`${id} ×`}
                        selected
                        colors={colors}
                        onPress={() => toggleSelectedModelId(id)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </View>

            {/* Token limits */}
            <View
              style={{
                flexDirection: layout.compact ? "column" : "row",
                gap: 10,
              }}
            >
              <View style={{ flex: 1, gap: 6 }}>
                <FieldLabel label={t("providers.defaultMaxInput")} colors={colors} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                  {INPUT_TOKEN_PRESETS.map((preset) => (
                    <SelectChip
                      key={preset}
                      label={formatTokenCount(preset)}
                      selected={addForm.maxInputTokens === preset}
                      colors={colors}
                      onPress={() => setAddForm((prev) => ({ ...prev, maxInputTokens: preset }))}
                    />
                  ))}
                </View>
                <StyledInput
                  value={addForm.maxInputTokens}
                  onChangeText={(maxInputTokens) =>
                    setAddForm((prev) => ({ ...prev, maxInputTokens }))
                  }
                  placeholder={t("providers.unlimitedPlaceholder")}
                  colors={colors}
                  keyboardType="numeric"
                />
              </View>

              <View style={{ flex: 1, gap: 6 }}>
                <FieldLabel label={t("providers.defaultMaxOutput")} colors={colors} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                  {OUTPUT_TOKEN_PRESETS.map((preset) => (
                    <SelectChip
                      key={preset}
                      label={formatTokenCount(preset)}
                      selected={addForm.maxOutputTokens === preset}
                      colors={colors}
                      onPress={() => setAddForm((prev) => ({ ...prev, maxOutputTokens: preset }))}
                    />
                  ))}
                </View>
                <StyledInput
                  value={addForm.maxOutputTokens}
                  onChangeText={(maxOutputTokens) =>
                    setAddForm((prev) => ({ ...prev, maxOutputTokens }))
                  }
                  placeholder={t("providers.unlimitedPlaceholder")}
                  colors={colors}
                  keyboardType="numeric"
                />
              </View>
            </View>

            {/* Capabilities */}
            <View style={{ gap: 6 }}>
              <FieldLabel label={t("providers.defaultCapabilities")} colors={colors} />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <SelectChip
                  label={t("providers.supportsTools")}
                  selected={addForm.supportsToolCall}
                  colors={colors}
                  onPress={() =>
                    setAddForm((prev) => ({ ...prev, supportsToolCall: !prev.supportsToolCall }))
                  }
                />
                <SelectChip
                  label={t("providers.supportsImages")}
                  selected={addForm.supportsImages}
                  colors={colors}
                  onPress={() =>
                    setAddForm((prev) => ({ ...prev, supportsImages: !prev.supportsImages }))
                  }
                />
                <SelectChip
                  label={t("providers.supportsReasoning")}
                  selected={addForm.supportsReasoning}
                  colors={colors}
                  onPress={() =>
                    setAddForm((prev) => ({ ...prev, supportsReasoning: !prev.supportsReasoning }))
                  }
                />
              </View>
            </View>

            {addError ? (
              <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                {addError}
              </Text>
            ) : null}

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <ActionButton
                label={t("common.cancel")}
                colors={colors}
                disabled={addSaving}
                onPress={() => setAddOpen(false)}
              />
              <ActionButton
                label={t("providers.saveProvider")}
                tone="accent"
                colors={colors}
                busy={addSaving}
                onPress={() => void handleSaveAddProvider()}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Modal 2: Edit Provider Group */}
      <Modal
        title={t("providers.editGroupTitle")}
        open={editGroup !== null}
        onOpenChange={(open) => {
          if (!open && !editGroupSaving) setEditGroup(null);
        }}
      >
        <Modal.Content>
          {editGroup ? (
            <View style={{ gap: 14 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {t("providers.editGroupNotice", { count: editGroup.modelCount })}
              </Text>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.vendorLabel")} colors={colors} />
                <StyledInput
                  value={editGroup.vendor}
                  onChangeText={(vendor) =>
                    setEditGroup((prev) => (prev ? { ...prev, vendor } : prev))
                  }
                  colors={colors}
                  editable={!editGroupSaving}
                />
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.protocolLabel")} colors={colors} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {protocolOptions.map((opt) => (
                    <SelectChip
                      key={opt.value}
                      label={opt.label}
                      selected={editGroup.protocol === opt.value}
                      colors={colors}
                      disabled={editGroupSaving}
                      onPress={() =>
                        setEditGroup((prev) => (prev ? { ...prev, protocol: opt.value } : prev))
                      }
                    />
                  ))}
                </View>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {protocolOptions.find((item) => item.value === editGroup.protocol)?.hint}
                </Text>
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.urlLabel")} required colors={colors} />
                <StyledInput
                  value={editGroup.url}
                  onChangeText={(url) =>
                    setEditGroup((prev) => (prev ? { ...prev, url } : prev))
                  }
                  colors={colors}
                  editable={!editGroupSaving}
                  keyboardType="url"
                />
              </View>

              <View style={{ gap: 6 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <FieldLabel label="API Key" hint={t("providers.apiKeyKeepHint")} colors={colors} />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setEditGroupShowKey((v) => !v)}
                  >
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
                      {editGroupShowKey ? t("common.hide") : t("common.show")}
                    </Text>
                  </Pressable>
                </View>
                <StyledInput
                  value={editGroup.apiKey}
                  onChangeText={(apiKey) =>
                    setEditGroup((prev) =>
                      prev ? { ...prev, apiKey, clearApiKey: false } : prev,
                    )
                  }
                  placeholder={
                    editGroup.hasExistingKey
                      ? t("providers.apiKeyKeepPlaceholder", {
                          preview: editGroup.existingKeyPreview || t("providers.keyConfigured"),
                        })
                      : t("providers.apiKeyNewPlaceholder")
                  }
                  colors={colors}
                  secureTextEntry={!editGroupShowKey}
                  editable={!editGroupSaving && !editGroup.clearApiKey}
                />
                {editGroup.hasExistingKey ? (
                  <View style={{ flexDirection: "row" }}>
                    <SelectChip
                      label={t("providers.clearAllKeys")}
                      selected={editGroup.clearApiKey}
                      colors={colors}
                      onPress={() =>
                        setEditGroup((prev) =>
                          prev
                            ? {
                                ...prev,
                                clearApiKey: !prev.clearApiKey,
                                apiKey: !prev.clearApiKey ? "" : prev.apiKey,
                              }
                            : prev,
                        )
                      }
                    />
                  </View>
                ) : null}
              </View>

              {editGroupError ? (
                <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                  {editGroupError}
                </Text>
              ) : null}

              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <ActionButton
                  label={t("common.cancel")}
                  colors={colors}
                  disabled={editGroupSaving}
                  onPress={() => setEditGroup(null)}
                />
                <ActionButton
                  label={t("providers.saveChanges")}
                  tone="accent"
                  colors={colors}
                  busy={editGroupSaving}
                  onPress={() => void handleSaveEditGroup()}
                />
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Modal 3: Add / Edit Single Model */}
      <Modal
        title={
          modelForm?.mode === "edit"
            ? t("providers.editModelTitle")
            : t("providers.addModelTitle")
        }
        open={modelForm !== null}
        onOpenChange={(open) => {
          if (!open && !modelSaving) setModelForm(null);
        }}
      >
        <Modal.Content>
          {modelForm ? (
            <View style={{ gap: 14 }}>
              <View style={{ gap: 6 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <FieldLabel label={t("providers.modelIdLabel")} required colors={colors} />
                  <ActionButton
                    label={t("providers.fetchRemoteShort")}
                    icon="RefreshCw"
                    compact
                    busy={modelRemoteFetching}
                    colors={colors}
                    onPress={() => void handleFetchRemoteForModel()}
                  />
                </View>
                <StyledInput
                  value={modelForm.id}
                  onChangeText={(id) =>
                    setModelForm((prev) => (prev ? { ...prev, id } : prev))
                  }
                  placeholder={t("providers.modelIdPlaceholder")}
                  colors={colors}
                  editable={!modelSaving}
                />
                {modelRemoteMsg ? (
                  <Text style={{ color: colors.statusSuccess, fontSize: 11 }}>{modelRemoteMsg}</Text>
                ) : null}
                {modelRemoteOptions.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                    {modelRemoteOptions.slice(0, 30).map((item) => (
                      <SelectChip
                        key={item.id}
                        label={item.id}
                        selected={modelForm.id === item.id}
                        colors={colors}
                        onPress={() =>
                          setModelForm((prev) =>
                            prev ? { ...prev, id: item.id, name: prev.name || item.id } : prev,
                          )
                        }
                      />
                    ))}
                  </View>
                ) : null}
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel
                  label={t("providers.displayNameLabel")}
                  hint={t("providers.displayNameHint")}
                  colors={colors}
                />
                <StyledInput
                  value={modelForm.name}
                  onChangeText={(name) =>
                    setModelForm((prev) => (prev ? { ...prev, name } : prev))
                  }
                  placeholder={modelForm.id || t("providers.displayNamePlaceholder")}
                  colors={colors}
                  editable={!modelSaving}
                />
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.vendorLabel")} colors={colors} />
                <StyledInput
                  value={modelForm.vendor}
                  onChangeText={(vendor) =>
                    setModelForm((prev) => (prev ? { ...prev, vendor } : prev))
                  }
                  colors={colors}
                  editable={!modelSaving}
                />
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.protocolLabel")} colors={colors} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {protocolOptions.map((opt) => (
                    <SelectChip
                      key={opt.value}
                      label={opt.label}
                      selected={modelForm.protocol === opt.value}
                      colors={colors}
                      disabled={modelSaving}
                      onPress={() =>
                        setModelForm((prev) => (prev ? { ...prev, protocol: opt.value } : prev))
                      }
                    />
                  ))}
                </View>
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.urlLabel")} required colors={colors} />
                <StyledInput
                  value={modelForm.url}
                  onChangeText={(url) =>
                    setModelForm((prev) => (prev ? { ...prev, url } : prev))
                  }
                  colors={colors}
                  editable={!modelSaving}
                  keyboardType="url"
                />
              </View>

              <View style={{ gap: 6 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <FieldLabel
                    label="API Key"
                    hint={
                      modelForm.mode === "add" && modelForm.inheritApiKeyFromModelId
                        ? t("providers.apiKeyInheritHint")
                        : t("providers.apiKeyKeepHint")
                    }
                    colors={colors}
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setModelShowKey((v) => !v)}
                  >
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
                      {modelShowKey ? t("common.hide") : t("common.show")}
                    </Text>
                  </Pressable>
                </View>
                <StyledInput
                  value={modelForm.apiKey}
                  onChangeText={(apiKey) =>
                    setModelForm((prev) =>
                      prev ? { ...prev, apiKey, clearApiKey: false } : prev,
                    )
                  }
                  placeholder={
                    modelForm.mode === "add" && modelForm.inheritApiKeyFromModelId
                      ? t("providers.apiKeyInheritPlaceholder", {
                          preview: modelForm.existingKeyPreview || t("providers.keyConfigured"),
                        })
                      : modelForm.hasExistingKey
                        ? t("providers.apiKeyKeepPlaceholder", {
                            preview: modelForm.existingKeyPreview || t("providers.keyConfigured"),
                          })
                        : t("providers.apiKeyEmptyPlaceholder")
                  }
                  colors={colors}
                  secureTextEntry={!modelShowKey}
                  editable={!modelSaving && !modelForm.clearApiKey}
                />
                {modelForm.mode === "edit" && modelForm.hasExistingKey ? (
                  <View style={{ flexDirection: "row" }}>
                    <SelectChip
                      label={t("providers.clearKey")}
                      selected={modelForm.clearApiKey}
                      colors={colors}
                      onPress={() =>
                        setModelForm((prev) =>
                          prev
                            ? {
                                ...prev,
                                clearApiKey: !prev.clearApiKey,
                                apiKey: !prev.clearApiKey ? "" : prev.apiKey,
                              }
                            : prev,
                        )
                      }
                    />
                  </View>
                ) : null}
              </View>

              <View
                style={{
                  flexDirection: layout.compact ? "column" : "row",
                  gap: 10,
                }}
              >
                <View style={{ flex: 1, gap: 6 }}>
                  <FieldLabel label={t("providers.maxInput")} colors={colors} />
                  <StyledInput
                    value={modelForm.maxInputTokens}
                    onChangeText={(maxInputTokens) =>
                      setModelForm((prev) => (prev ? { ...prev, maxInputTokens } : prev))
                    }
                    placeholder={t("providers.unlimitedPlaceholder")}
                    colors={colors}
                    keyboardType="numeric"
                  />
                </View>
                <View style={{ flex: 1, gap: 6 }}>
                  <FieldLabel label={t("providers.maxOutput")} colors={colors} />
                  <StyledInput
                    value={modelForm.maxOutputTokens}
                    onChangeText={(maxOutputTokens) =>
                      setModelForm((prev) => (prev ? { ...prev, maxOutputTokens } : prev))
                    }
                    placeholder={t("providers.unlimitedPlaceholder")}
                    colors={colors}
                    keyboardType="numeric"
                  />
                </View>
                <View style={{ flex: 1, gap: 6 }}>
                  <FieldLabel label={t("providers.temperature")} hint="0–2" colors={colors} />
                  <StyledInput
                    value={modelForm.temperature}
                    onChangeText={(temperature) =>
                      setModelForm((prev) => (prev ? { ...prev, temperature } : prev))
                    }
                    placeholder={t("providers.temperaturePlaceholder")}
                    colors={colors}
                    keyboardType="numeric"
                  />
                </View>
              </View>

              <View style={{ gap: 6 }}>
                <FieldLabel label={t("providers.modelCapabilitiesState")} colors={colors} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <SelectChip
                    label={t("providers.supportsTools")}
                    selected={modelForm.supportsToolCall}
                    colors={colors}
                    onPress={() =>
                      setModelForm((prev) =>
                        prev ? { ...prev, supportsToolCall: !prev.supportsToolCall } : prev,
                      )
                    }
                  />
                  <SelectChip
                    label={t("providers.supportsImages")}
                    selected={modelForm.supportsImages}
                    colors={colors}
                    onPress={() =>
                      setModelForm((prev) =>
                        prev ? { ...prev, supportsImages: !prev.supportsImages } : prev,
                      )
                    }
                  />
                  <SelectChip
                    label={t("providers.supportsReasoning")}
                    selected={modelForm.supportsReasoning}
                    colors={colors}
                    onPress={() =>
                      setModelForm((prev) =>
                        prev ? { ...prev, supportsReasoning: !prev.supportsReasoning } : prev,
                      )
                    }
                  />
                  <SelectChip
                    label={
                      modelForm.disabled
                        ? t("providers.modelDisabledNow")
                        : t("providers.modelEnabledNow")
                    }
                    selected={!modelForm.disabled}
                    colors={colors}
                    onPress={() =>
                      setModelForm((prev) =>
                        prev ? { ...prev, disabled: !prev.disabled } : prev,
                      )
                    }
                  />
                </View>
              </View>

              {modelError ? (
                <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                  {modelError}
                </Text>
              ) : null}

              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <ActionButton
                  label={t("common.cancel")}
                  colors={colors}
                  disabled={modelSaving}
                  onPress={() => setModelForm(null)}
                />
                <ActionButton
                  label={
                    modelForm.mode === "edit"
                      ? t("providers.saveModel")
                      : t("providers.addModel")
                  }
                  tone="accent"
                  colors={colors}
                  busy={modelSaving}
                  onPress={() => void handleSaveModel()}
                />
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Modal 4: Confirm Delete */}
      <Modal
        title={
          deleteTarget?.kind === "group"
            ? t("providers.deleteGroupTitle")
            : t("providers.deleteModelTitle")
        }
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <Modal.Content>
          {deleteTarget ? (
            <View style={{ gap: 14 }}>
              <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 20 }}>
                {deleteTarget.kind === "group"
                  ? t("providers.deleteGroupBody", {
                      vendor: deleteTarget.group.vendor,
                      count: deleteTarget.group.totalCount,
                    })
                  : t("providers.deleteModelBody", {
                      name: deleteTarget.model.name,
                      id: deleteTarget.model.id,
                    })}
              </Text>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <ActionButton
                  label={t("common.cancel")}
                  colors={colors}
                  disabled={deleting}
                  onPress={() => setDeleteTarget(null)}
                />
                <ActionButton
                  label={t("common.confirmDelete")}
                  tone="danger"
                  colors={colors}
                  busy={deleting}
                  onPress={() => void handleConfirmDelete()}
                />
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    </View>
  );
}
