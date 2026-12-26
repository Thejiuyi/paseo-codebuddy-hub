import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const CustomModelProtocolSchema = z.enum([
  "openai-completions",
  "openai-responses",
  "custom-url",
]);
export type CustomModelProtocol = z.infer<typeof CustomModelProtocolSchema>;

export const ApiKeyModeSchema = z.enum(["none", "plaintext", "env", "encrypted"]);
export type ApiKeyMode = z.infer<typeof ApiKeyModeSchema>;

export const CustomModelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  vendor: z.string(),
  url: z.string(),
  protocol: CustomModelProtocolSchema,
  hasApiKey: z.boolean(),
  apiKeyMode: ApiKeyModeSchema,
  apiKeyPreview: z.string().nullable(),
  maxInputTokens: z.number().nullable(),
  maxOutputTokens: z.number().nullable(),
  temperature: z.number().nullable(),
  supportsToolCall: z.boolean(),
  supportsImages: z.boolean(),
  supportsReasoning: z.boolean(),
  disabled: z.boolean(),
  groupKey: z.string(),
});
export type CustomModelInfo = z.infer<typeof CustomModelInfoSchema>;

export const ProviderGroupInfoSchema = z.object({
  groupKey: z.string(),
  vendor: z.string(),
  url: z.string(),
  displayUrl: z.string(),
  protocol: CustomModelProtocolSchema,
  hasApiKey: z.boolean(),
  apiKeyMode: ApiKeyModeSchema,
  apiKeyPreview: z.string().nullable(),
  enabledCount: z.number(),
  totalCount: z.number(),
  models: z.array(CustomModelInfoSchema),
});
export type ProviderGroupInfo = z.infer<typeof ProviderGroupInfoSchema>;

export const ProvidersStateSchema = z.object({
  ok: z.boolean(),
  path: z.string(),
  fileExists: z.boolean(),
  groups: z.array(ProviderGroupInfoSchema),
  totalModels: z.number(),
  enabledModels: z.number(),
  error: z.string().nullable(),
});
export type ProvidersState = z.infer<typeof ProvidersStateSchema>;

export const ProviderMutationResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  error: z.string().nullable(),
  refreshedProviders: z.array(z.string()),
  state: ProvidersStateSchema,
});
export type ProviderMutationResult = z.infer<typeof ProviderMutationResultSchema>;

export const ModelDraftInputSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  vendor: z.string(),
  url: z.string(),
  protocol: CustomModelProtocolSchema,
  apiKey: z.string().optional(),
  clearApiKey: z.boolean().optional(),
  inheritApiKeyFromModelId: z.string().optional(),
  maxInputTokens: z.number().nullable().optional(),
  maxOutputTokens: z.number().nullable().optional(),
  temperature: z.number().nullable().optional(),
  supportsToolCall: z.boolean(),
  supportsImages: z.boolean(),
  supportsReasoning: z.boolean(),
  disabled: z.boolean().optional(),
});
export type ModelDraftInput = z.infer<typeof ModelDraftInputSchema>;

export const BatchModelItemInputSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  maxInputTokens: z.number().nullable().optional(),
  maxOutputTokens: z.number().nullable().optional(),
  temperature: z.number().nullable().optional(),
  supportsToolCall: z.boolean(),
  supportsImages: z.boolean(),
  supportsReasoning: z.boolean(),
});
export type BatchModelItemInput = z.infer<typeof BatchModelItemInputSchema>;

export const RemoteModelOptionSchema = z.object({
  id: z.string(),
  ownedBy: z.string().nullable(),
});
export type RemoteModelOption = z.infer<typeof RemoteModelOptionSchema>;

export interface ProviderPreset {
  id: string;
  label: string;
  vendor: string;
  url: string;
  protocol: CustomModelProtocol;
  sampleModels: string[];
  apiKeyPlaceholder: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    vendor: "OpenAI",
    url: "https://api.openai.com/v1/chat/completions",
    protocol: "openai-completions",
    sampleModels: ["gpt-5", "gpt-4.1"],
    apiKeyPlaceholder: "sk-... or ${OPENAI_API_KEY}",
  },
  {
    id: "openai-responses",
    label: "OpenAI Responses",
    vendor: "OpenAI",
    url: "https://api.openai.com/v1/responses",
    protocol: "openai-responses",
    sampleModels: ["gpt-5", "o3"],
    apiKeyPlaceholder: "sk-... or ${OPENAI_API_KEY}",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    vendor: "DeepSeek",
    url: "https://api.deepseek.com/v1/chat/completions",
    protocol: "openai-completions",
    sampleModels: ["deepseek-chat", "deepseek-reasoner"],
    apiKeyPlaceholder: "sk-... or ${DEEPSEEK_API_KEY}",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    vendor: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    protocol: "openai-completions",
    sampleModels: ["anthropic/claude-sonnet-4.5", "openai/gpt-5"],
    apiKeyPlaceholder: "sk-or-... or ${OPENROUTER_API_KEY}",
  },
  {
    id: "zhipu",
    label: "Zhipu GLM",
    vendor: "Zhipu",
    url: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    protocol: "openai-completions",
    sampleModels: ["glm-4.7", "glm-4.5-air"],
    apiKeyPlaceholder: "API key or ${ZHIPU_API_KEY}",
  },
  {
    id: "siliconflow",
    label: "SiliconFlow",
    vendor: "SiliconFlow",
    url: "https://api.siliconflow.cn/v1/chat/completions",
    protocol: "openai-completions",
    sampleModels: ["deepseek-ai/DeepSeek-V3.2", "Qwen/Qwen3-Coder-480B-A35B-Instruct"],
    apiKeyPlaceholder: "sk-... or ${SILICONFLOW_API_KEY}",
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    vendor: "Ollama",
    url: "http://127.0.0.1:11434/v1/chat/completions",
    protocol: "openai-completions",
    sampleModels: ["qwen3-coder:30b", "deepseek-r1:14b"],
    apiKeyPlaceholder: "Usually empty for local",
  },
  {
    id: "custom",
    label: "Custom Compatible",
    vendor: "Custom",
    url: "",
    protocol: "openai-completions",
    sampleModels: [],
    apiKeyPlaceholder: "sk-... or ${MY_API_KEY}",
  },
];

export const listProvidersRpc = defineRpc({
  name: "codebuddy.providers.list",
  input: z.object({}),
  output: ProvidersStateSchema,
});

export const saveCustomModelRpc = defineRpc({
  name: "codebuddy.providers.save-model",
  input: z.object({
    previousId: z.string().optional(),
    model: ModelDraftInputSchema,
  }),
  output: ProviderMutationResultSchema,
});

export const addProviderModelsRpc = defineRpc({
  name: "codebuddy.providers.add-provider",
  input: z.object({
    vendor: z.string(),
    url: z.string(),
    protocol: CustomModelProtocolSchema,
    apiKey: z.string().optional(),
    models: z.array(BatchModelItemInputSchema).min(1),
  }),
  output: ProviderMutationResultSchema,
});

export const updateProviderGroupRpc = defineRpc({
  name: "codebuddy.providers.update-group",
  input: z.object({
    groupKey: z.string(),
    vendor: z.string(),
    url: z.string(),
    protocol: CustomModelProtocolSchema,
    apiKey: z.string().optional(),
    clearApiKey: z.boolean().optional(),
  }),
  output: ProviderMutationResultSchema,
});

export const deleteCustomModelRpc = defineRpc({
  name: "codebuddy.providers.delete-model",
  input: z.object({
    id: z.string(),
  }),
  output: ProviderMutationResultSchema,
});

export const deleteProviderGroupRpc = defineRpc({
  name: "codebuddy.providers.delete-group",
  input: z.object({
    groupKey: z.string(),
  }),
  output: ProviderMutationResultSchema,
});

export const toggleModelDisabledRpc = defineRpc({
  name: "codebuddy.providers.toggle-disabled",
  input: z.object({
    id: z.string(),
    disabled: z.boolean(),
  }),
  output: ProviderMutationResultSchema,
});

export const fetchRemoteModelsRpc = defineRpc({
  name: "codebuddy.providers.fetch-remote-models",
  input: z.object({
    url: z.string(),
    apiKey: z.string().optional(),
    sourceModelId: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    models: z.array(RemoteModelOptionSchema),
    endpoint: z.string().nullable(),
    latencyMs: z.number().nullable(),
    message: z.string(),
    error: z.string().nullable(),
  }),
});

export const refreshProviderCatalogRpc = defineRpc({
  name: "codebuddy.providers.refresh-catalog",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    refreshedProviders: z.array(z.string()),
    message: z.string(),
    error: z.string().nullable(),
  }),
});
