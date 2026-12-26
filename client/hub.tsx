import {
  useTranslation,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { AccountsSection } from "./accounts";
import { messages } from "./i18n";
import { CODEBUDDY_ICON_SVG } from "./icon";
import { ProvidersSection } from "./providers";

export const HUB_SCREEN_ID = "codebuddy-hub";
export type HubTab = "accounts" | "providers";

function resolveTab(raw: unknown): HubTab | null {
  return raw === "accounts" || raw === "providers" ? raw : null;
}

export function HubSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={{ svg: CODEBUDDY_ICON_SVG }}
      label="CodeBuddy Hub"
      active={currentScreen?.screenId === HUB_SCREEN_ID}
      onPress={() => openScreen({ screenId: HUB_SCREEN_ID })}
    />
  );
}

export function HubScreen({ theme, layout, params }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const colors = theme.colors;
  const paramTab = resolveTab((params as { tab?: string } | undefined)?.tab);
  const [activeTab, setActiveTab] = useState<HubTab>(paramTab ?? "accounts");
  const [loginTrigger, setLoginTrigger] = useState(0);

  useEffect(() => {
    if (paramTab) {
      setActiveTab(paramTab);
    }
  }, [paramTab]);

  useEffect(() => {
    if ((params as { action?: string } | undefined)?.action === "login") {
      setActiveTab("accounts");
      setLoginTrigger((prev) => prev + 1);
    }
  }, [params]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{
        width: "100%",
        maxWidth: 860,
        alignSelf: "center",
        paddingHorizontal: layout.compact ? 12 : 20,
        paddingVertical: layout.compact ? 12 : 20,
        gap: 16,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Icon icon={{ svg: CODEBUDDY_ICON_SVG }} size={20} color={colors.foreground} />
        <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
          <Text
            style={{
              color: colors.foreground,
              fontSize: theme.fontSize?.xl ?? 19,
              fontWeight: "600",
            }}
          >
            CodeBuddy Hub
          </Text>
          <Text
            style={{
              color: colors.foregroundMuted,
              fontSize: theme.fontSize?.sm ?? 12,
              lineHeight: 17,
            }}
          >
            {t("hub.subtitle")}
          </Text>
        </View>
      </View>

      {/* Segmented tab bar */}
      <View
        style={{
          flexDirection: "row",
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          borderRadius: 12,
          padding: 4,
          gap: 4,
          alignSelf: layout.compact ? "stretch" : "flex-start",
        }}
      >
        {(
          [
            { id: "accounts", label: t("hub.tabAccounts"), icon: "Users" },
            { id: "providers", label: t("hub.tabProviders"), icon: "Server" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={tab.label}
              onPress={() => setActiveTab(tab.id)}
              style={{
                ...(layout.compact ? { flex: 1 } : { flexShrink: 0 }),
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 9,
                backgroundColor: active ? colors.accent : "transparent",
              }}
            >
              <Icon
                name={tab.icon}
                size={14}
                color={active ? colors.accentForeground : colors.foregroundMuted}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: active ? colors.accentForeground : colors.foreground,
                  fontSize: 13,
                  fontWeight: "600",
                }}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {activeTab === "accounts" ? (
        <AccountsSection theme={theme} layout={layout} loginTrigger={loginTrigger} />
      ) : (
        <ProvidersSection theme={theme} layout={layout} />
      )}
    </ScrollView>
  );
}
