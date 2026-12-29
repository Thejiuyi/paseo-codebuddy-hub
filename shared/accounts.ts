import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RegionSchema = z.enum(["cn", "intl", "enterprise", "ioa", "unknown"]);

export const AccountInfoSchema = z.object({
  key: z.string(),
  uid: z.string(),
  domain: z.string(),
  nickname: z.string(),
  region: RegionSchema,
  active: z.boolean(),
  fromCcSwitch: z.boolean(),
  refreshExpiresAt: z.number().nullable(),
  authenticatedAt: z.number().nullable(),
  enterpriseEndpoint: z.string().nullable().optional(),
});

export const AccountsStateSchema = z.object({
  ok: z.boolean(),
  accounts: z.array(AccountInfoSchema),
  currentKey: z.string().nullable(),
  currentNickname: z.string().nullable(),
  currentDomain: z.string().nullable(),
  providers: z.array(z.string()),
  authPath: z.string(),
  savedEnterpriseEndpoint: z.string().nullable().optional(),
  providerShadowed: z.boolean().optional(),
  shadowedProviderExtends: z.string().nullable().optional(),
  error: z.string().nullable(),
});

export const AgentReloadResultSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  ok: z.boolean(),
  /** True when the agent is mid-turn and will reload once its turn finishes. */
  deferred: z.boolean(),
  error: z.string().nullable(),
});

export const SwitchResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  error: z.string().nullable(),
  currentKey: z.string().nullable(),
  refreshedProviders: z.array(z.string()),
  agents: z.array(AgentReloadResultSchema),
  /** True while at least one agent is waiting for its turn to finish before reloading. */
  pending: z.boolean(),
});

export const listAccountsRpc = defineRpc({
  name: "codebuddy.accounts.list",
  input: z.object({}),
  output: AccountsStateSchema,
});

export const switchAccountRpc = defineRpc({
  name: "codebuddy.accounts.switch",
  input: z.object({ key: z.string() }),
  output: SwitchResultSchema,
});

export const refreshAgentsRpc = defineRpc({
  name: "codebuddy.accounts.refresh",
  input: z.object({}),
  output: SwitchResultSchema,
});

export const syncAccountsRpc = defineRpc({
  name: "codebuddy.accounts.sync",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    pending: z.boolean(),
    message: z.string(),
    error: z.string().nullable(),
  }),
});

export const UnshadowProviderResultSchema = z.object({
  ok: z.boolean(),
  changed: z.boolean(),
  message: z.string(),
  error: z.string().nullable(),
});

export const unshadowProviderRpc = defineRpc({
  name: "codebuddy.accounts.unshadow-provider",
  input: z.object({}),
  output: UnshadowProviderResultSchema,
});

export const removeAccountRpc = defineRpc({
  name: "codebuddy.accounts.remove",
  input: z.object({ key: z.string() }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    error: z.string().nullable(),
  }),
});

export const LoginRegionSchema = z.enum(["cn", "intl", "enterprise", "ioa"]);

export const LoginPhaseSchema = z.enum([
  "waiting_browser",
  "fetching_account",
  "saving",
  "succeeded",
  "failed",
  "canceled",
  "expired",
]);

export const LoginStartResultSchema = z.object({
  ok: z.boolean(),
  sessionId: z.string().nullable(),
  region: LoginRegionSchema,
  authUrl: z.string().nullable(),
  expiresAt: z.number().nullable(),
  error: z.string().nullable(),
});

export const LoginStatusResultSchema = z.object({
  ok: z.boolean(),
  sessionId: z.string(),
  region: LoginRegionSchema,
  phase: LoginPhaseSchema,
  authUrl: z.string().nullable(),
  expiresAt: z.number().nullable(),
  message: z.string(),
  error: z.string().nullable(),
  account: AccountInfoSchema.nullable(),
  switched: z.boolean(),
  switchResult: SwitchResultSchema.nullable(),
});

export const LoginCancelResultSchema = z.object({
  ok: z.boolean(),
  canceled: z.boolean(),
  message: z.string(),
});

export const startAccountLoginRpc = defineRpc({
  name: "codebuddy.accounts.login-start",
  input: z.object({
    region: LoginRegionSchema,
    switchAfterLogin: z.boolean().default(true),
    enterpriseEndpoint: z.string().optional(),
  }),
  output: LoginStartResultSchema,
});

export const getAccountLoginStatusRpc = defineRpc({
  name: "codebuddy.accounts.login-status",
  input: z.object({ sessionId: z.string() }),
  output: LoginStatusResultSchema,
});

export const cancelAccountLoginRpc = defineRpc({
  name: "codebuddy.accounts.login-cancel",
  input: z.object({ sessionId: z.string() }),
  output: LoginCancelResultSchema,
});

export type Region = z.infer<typeof RegionSchema>;
export type AccountInfo = z.infer<typeof AccountInfoSchema>;
export type AccountsState = z.infer<typeof AccountsStateSchema>;
export type AgentReloadResult = z.infer<typeof AgentReloadResultSchema>;
export type SwitchResult = z.infer<typeof SwitchResultSchema>;
export type LoginRegion = z.infer<typeof LoginRegionSchema>;
export type LoginPhase = z.infer<typeof LoginPhaseSchema>;
export type LoginStartResult = z.infer<typeof LoginStartResultSchema>;
export type LoginStatusResult = z.infer<typeof LoginStatusResultSchema>;
export type LoginCancelResult = z.infer<typeof LoginCancelResultSchema>;
export type UnshadowProviderResult = z.infer<typeof UnshadowProviderResultSchema>;
