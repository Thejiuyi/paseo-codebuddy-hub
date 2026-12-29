import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  clearAuthRecoveryAttempt,
  handleAgentOpenBefore,
  readAccountsState,
  recoverFromAuthFailure,
  refreshCodeBuddyAgents,
  reloadDeferredAgent,
  rememberPaseoApi,
  removeCcSwitchAccount,
  startExternalAuthWatcher,
  switchAccount,
  syncCurrentAccountToCcSwitch,
  unshadowCodeBuddyProvider,
} from "./server/accounts.ts";
import { discover, fetchReport } from "./server/codebuddy.ts";
import {
  cancelAccountLogin,
  getAccountLoginStatus,
  startAccountLogin,
  stopAllLoginSessions,
} from "./server/login.ts";
import {
  addProviderModels,
  deleteCustomModel,
  deleteProviderGroup,
  fetchRemoteModels,
  listProviders,
  refreshProviderCatalog,
  saveCustomModel,
  toggleModelDisabled,
  updateProviderGroup,
} from "./server/providers.ts";
import { claimReward, getRewardStatus } from "./server/rewards.ts";
import { collectTurnCredits, noteTurnStart } from "./server/turn-credits.ts";
import { createCodeBuddyProvider } from "./server/workbuddy-provider.ts";
import {
  cancelAccountLoginRpc,
  getAccountLoginStatusRpc,
  listAccountsRpc,
  refreshAgentsRpc,
  removeAccountRpc,
  startAccountLoginRpc,
  switchAccountRpc,
  syncAccountsRpc,
  unshadowProviderRpc,
} from "./shared/accounts.ts";
import {
  addProviderModelsRpc,
  deleteCustomModelRpc,
  deleteProviderGroupRpc,
  fetchRemoteModelsRpc,
  listProvidersRpc,
  refreshProviderCatalogRpc,
  saveCustomModelRpc,
  toggleModelDisabledRpc,
  updateProviderGroupRpc,
} from "./shared/providers.ts";
import { rewardClaimRpc, rewardStatusRpc } from "./shared/rewards.ts";
import { TURN_CREDITS_KIND, TurnCreditsSchema } from "./shared/timeline.ts";

const usageInput = z.object({ path: z.string(), accountKey: z.string() }).strict();

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "codebuddy-credits",
    label: "CodeBuddy",
    icon: "assets/icon.svg",
    input: usageInput,
    refresh: "manual",
    discover,
    fetch: async (value) => fetchReport(usageInput.parse(value)),
  });

  server.registerProvider(createCodeBuddyProvider());

  server.handle(listAccountsRpc, async (_input, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await readAccountsState(paseo);
    } catch (error) {
      return {
        ok: false,
        accounts: [],
        currentKey: null,
        currentNickname: null,
        currentDomain: null,
        providers: [],
        authPath: "",
        providerShadowed: false,
        shadowedProviderExtends: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(unshadowProviderRpc, async (_input, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await unshadowCodeBuddyProvider(paseo);
    } catch (error) {
      return {
        ok: false,
        changed: false,
        message: "解除遮蔽失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(switchAccountRpc, async ({ key }, { paseo }) => {
    try {
      return await switchAccount(key, paseo);
    } catch (error) {
      return {
        ok: false,
        message: "切换账号失败",
        error: error instanceof Error ? error.message : String(error),
        currentKey: null,
        refreshedProviders: [],
        agents: [],
        pending: false,
      };
    }
  });

  server.handle(refreshAgentsRpc, async (_input, { paseo }) => {
    try {
      return await refreshCodeBuddyAgents(paseo);
    } catch (error) {
      return {
        ok: false,
        message: "刷新失败",
        error: error instanceof Error ? error.message : String(error),
        currentKey: null,
        refreshedProviders: [],
        agents: [],
        pending: false,
      };
    }
  });

  server.handle(syncAccountsRpc, async (_input, { paseo }) => {
    try {
      return await syncCurrentAccountToCcSwitch(paseo);
    } catch (error) {
      return {
        ok: false,
        pending: false,
        message: "同步失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(removeAccountRpc, async ({ key }) => {
    try {
      return await removeCcSwitchAccount(key);
    } catch (error) {
      return {
        ok: false,
        message: "移除失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(startAccountLoginRpc, async ({ region, switchAfterLogin, enterpriseEndpoint }, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await startAccountLogin({ region, switchAfterLogin, enterpriseEndpoint }, paseo);
    } catch (error) {
      return {
        ok: false,
        sessionId: null,
        region,
        authUrl: null,
        expiresAt: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(getAccountLoginStatusRpc, async ({ sessionId }, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return getAccountLoginStatus(sessionId, paseo);
    } catch (error) {
      return {
        ok: false,
        sessionId,
        region: "cn" as const,
        phase: "failed" as const,
        authUrl: null,
        expiresAt: null,
        message: "查询登录状态失败",
        error: error instanceof Error ? error.message : String(error),
        account: null,
        switched: false,
        switchResult: null,
      };
    }
  });

  server.handle(cancelAccountLoginRpc, async ({ sessionId }) => {
    try {
      return cancelAccountLogin(sessionId);
    } catch (error) {
      return {
        ok: false,
        canceled: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(rewardStatusRpc, ({ edition, accountKey }) => getRewardStatus(edition, accountKey));
  server.handle(rewardClaimRpc, ({ edition, accountKey }) => claimReward(edition, accountKey));

  const emptyProvidersState = (error: string) => ({
    ok: false,
    path: "",
    fileExists: false,
    groups: [],
    totalModels: 0,
    enabledModels: 0,
    error,
  });

  server.handle(listProvidersRpc, async () => {
    try {
      return await listProviders();
    } catch (error) {
      return emptyProvidersState(error instanceof Error ? error.message : String(error));
    }
  });

  server.handle(saveCustomModelRpc, async (input, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await saveCustomModel(input, paseo);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: "保存失败",
        error: msg,
        refreshedProviders: [],
        state: emptyProvidersState(msg),
      };
    }
  });

  server.handle(addProviderModelsRpc, async (input, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await addProviderModels(input, paseo);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: "添加供应商失败",
        error: msg,
        refreshedProviders: [],
        state: emptyProvidersState(msg),
      };
    }
  });

  server.handle(updateProviderGroupRpc, async (input, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await updateProviderGroup(input, paseo);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: "更新供应商失败",
        error: msg,
        refreshedProviders: [],
        state: emptyProvidersState(msg),
      };
    }
  });

  server.handle(deleteCustomModelRpc, async ({ id }, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await deleteCustomModel(id, paseo);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: "删除失败",
        error: msg,
        refreshedProviders: [],
        state: emptyProvidersState(msg),
      };
    }
  });

  server.handle(deleteProviderGroupRpc, async ({ groupKey }, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await deleteProviderGroup(groupKey, paseo);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: "删除供应商失败",
        error: msg,
        refreshedProviders: [],
        state: emptyProvidersState(msg),
      };
    }
  });

  server.handle(toggleModelDisabledRpc, async ({ id, disabled }, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await toggleModelDisabled(id, disabled, paseo);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: "操作失败",
        error: msg,
        refreshedProviders: [],
        state: emptyProvidersState(msg),
      };
    }
  });

  server.handle(fetchRemoteModelsRpc, async (input) => {
    try {
      return await fetchRemoteModels(input);
    } catch (error) {
      return {
        ok: false,
        models: [],
        endpoint: null,
        latencyMs: null,
        message: "拉取失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(refreshProviderCatalogRpc, async (_input, { paseo }) => {
    rememberPaseoApi(paseo);
    try {
      return await refreshProviderCatalog(paseo);
    } catch (error) {
      return {
        ok: false,
        refreshedProviders: [],
        message: "刷新模型目录失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  const removeOpenBeforeHook = server.addHook(
    "agent.open.before",
    async ({ request }, { paseo }) => handleAgentOpenBefore(request, paseo),
  );

  const removeCreateHook = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    rememberPaseoApi(paseo, { skipAgentId: agent.id });
  });

  const removeTurnBeforeHook = server.addHook(
    "agent.turn.before",
    async ({ agent }, { paseo }) => {
      rememberPaseoApi(paseo, { deferAgentId: agent.id });
      try {
        await noteTurnStart(paseo, agent, Date.now());
      } catch (error) {
        console.error("[codebuddy-hub] could not record turn start", error);
      }
    },
  );

  const removeTurnAfterHook = server.addHook(
    "agent.turn.after",
    async ({ agent, turnId, outcome }, { paseo }) => {
      rememberPaseoApi(paseo);
      const status =
        outcome?.kind === "failed" || outcome?.kind === "canceled" ? outcome.kind : "completed";
      try {
        const data = await collectTurnCredits(paseo, agent, status);
        if (data) {
          const parsed = TurnCreditsSchema.parse(data);
          await paseo.agents.ref(agent.id).timeline.append({
            type: "plugin",
            id: `${TURN_CREDITS_KIND}:${agent.id}:${turnId ?? Date.now()}`,
            kind: TURN_CREDITS_KIND,
            version: 1,
            data: parsed,
          });
        }
      } catch (error) {
        console.error("[codebuddy-hub] could not publish turn credits", error);
      }
      if (outcome?.kind === "completed") {
        clearAuthRecoveryAttempt(agent.id);
      }
      const reloadedDeferred = await reloadDeferredAgent(paseo, agent.id);
      if (!reloadedDeferred) {
        await recoverFromAuthFailure(paseo, agent, outcome);
      }
    },
  );

  const stopWatcher = startExternalAuthWatcher();

  return () => {
    stopAllLoginSessions();
    stopWatcher();
    removeOpenBeforeHook();
    removeCreateHook();
    removeTurnBeforeHook();
    removeTurnAfterHook();
  };
}
