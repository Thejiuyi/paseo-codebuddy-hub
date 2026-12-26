import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HUB_SCREEN_ID, HubScreen, HubSidebarItem } from "./client/hub";
import { messages } from "./client/i18n";
import { CodeBuddyTurnCreditsRow } from "./client/timeline";
import { TURN_CREDITS_KIND, TurnCreditsSchema } from "./shared/timeline";

export default function contribute(client: PluginClientContext) {
  const removeTimeline = client.addTimelineRenderer({
    kind: TURN_CREDITS_KIND,
    version: 1,
    schema: TurnCreditsSchema,
    Component: CodeBuddyTurnCreditsRow,
  });
  const removeScreen = client.addScreen({
    id: HUB_SCREEN_ID,
    title: "CodeBuddy Hub",
    Component: HubScreen,
  });
  const removeSidebar = client.addSidebarFooterItem({
    id: "codebuddy-hub-nav",
    title: "CodeBuddy Hub",
    Component: HubSidebarItem,
  });
  const removeAccountsCommand = client.addCommandCenterItem({
    id: "codebuddy-hub-accounts-cmd",
    title: messages.message("cmd.switchAccount"),
    icon: "Users",
    keywords: ["codebuddy", "hub", "账号", "account", "切换", "switch"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: HUB_SCREEN_ID, params: { tab: "accounts" } });
    },
  });
  const removeLoginCommand = client.addCommandCenterItem({
    id: "codebuddy-hub-login-cmd",
    title: messages.message("cmd.signIn"),
    icon: "LogIn",
    keywords: [
      "codebuddy",
      "hub",
      "登录",
      "login",
      "sign in",
      "账号",
      "account",
      "oauth",
      "国际版",
      "国内版",
      "enterprise",
      "企业",
      "ioa",
    ],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: HUB_SCREEN_ID, params: { tab: "accounts", action: "login" } });
    },
  });
  const removeRewardsCommand = client.addCommandCenterItem({
    id: "codebuddy-hub-rewards-cmd",
    title: messages.message("cmd.dailyCredits"),
    icon: "Gift",
    keywords: ["codebuddy", "workbuddy", "hub", "奖励", "积分", "签到", "rewards", "credits", "buddy加油站"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: HUB_SCREEN_ID, params: { tab: "accounts" } });
    },
  });
  const removeProvidersCommand = client.addCommandCenterItem({
    id: "codebuddy-hub-providers-cmd",
    title: messages.message("cmd.manageProviders"),
    icon: "Server",
    keywords: ["codebuddy", "hub", "供应商", "provider", "模型", "model", "models.json", "api"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: HUB_SCREEN_ID, params: { tab: "providers" } });
    },
  });
  return () => {
    removeTimeline();
    removeScreen();
    removeSidebar();
    removeAccountsCommand();
    removeLoginCommand();
    removeRewardsCommand();
    removeProvidersCommand();
  };
}
