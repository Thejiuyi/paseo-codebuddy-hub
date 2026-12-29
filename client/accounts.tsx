import {
  openExternalUrl,
  useRpc,
  useTranslation,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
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
  type AccountInfo,
  type AccountsState,
  type AgentReloadResult,
  type LoginRegion,
  type LoginStatusResult,
  type SwitchResult,
} from "../shared/accounts";

import {
  rewardClaimRpc,
  rewardStatusRpc,
  type RewardEdition,
  type RewardStatus,
} from "../shared/rewards";
import { isZhLocale, messages } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];
type TranslateFn = ReturnType<typeof useTranslation<typeof messages.resources.en>>["t"];

function hasCjk(value: string | undefined | null): boolean {
  return Boolean(value && /[\u4e00-\u9fff]/.test(value));
}

function regionLabel(region: AccountInfo["region"], t: TranslateFn): string {
  if (region === "cn") return t("region.cn");
  if (region === "intl") return t("region.intl");
  if (region === "enterprise") return t("region.enterprise");
  if (region === "ioa") return t("region.ioa");
  return t("region.unknown");
}

interface AccountRewardState {
  loading: boolean;
  claiming: boolean;
  status?: RewardStatus;
  error?: string;
}

function isRewardRegion(region: AccountInfo["region"]): region is RewardEdition {
  return region === "cn" || region === "intl";
}

function formatCredits(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function regionBadgeColor(region: AccountInfo["region"], colors: Colors): string {
  if (region === "cn") return colors.accent;
  if (region === "intl") return colors.statusWarning;
  if (region === "enterprise") return colors.statusSuccess;
  if (region === "ioa") return colors.foreground;
  return colors.foregroundMuted;
}

function formatDate(value: number | null, locale: string, unknownLabel: string): string {
  if (!value) return unknownLabel;
  try {
    return new Date(value).toLocaleDateString(isZhLocale(locale) ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return new Date(value).toISOString().slice(0, 10);
  }
}

function accountSubtitle(account: AccountInfo, unknownDomain: string): string {
  const uid = account.uid.length > 12 ? `${account.uid.slice(0, 8)}…${account.uid.slice(-4)}` : account.uid;
  return `${uid} · ${account.domain || unknownDomain}`;
}

function ActionButton({
  label,
  icon,
  colors,
  onPress,
  disabled,
  busy,
  tone = "default",
}: {
  label: string;
  icon?: string;
  colors: Colors;
  onPress(): void;
  disabled?: boolean;
  busy?: boolean;
  tone?: "default" | "accent" | "danger";
}) {
  const { t } = useTranslation(messages);
  const background =
    tone === "accent" ? colors.accent : tone === "danger" ? colors.surface1 : colors.surface1;
  const borderColor = tone === "danger" ? colors.statusDanger : colors.border;
  const textColor =
    tone === "accent" ? colors.accentForeground : tone === "danger" ? colors.statusDanger : colors.foreground;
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
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 9,
        backgroundColor: background,
        borderWidth: tone === "accent" ? 0 : 1,
        borderColor,
        opacity: disabled || busy ? 0.55 : 1,
      }}
    >
      {icon ? <Icon name={icon} size={13} color={textColor} /> : null}
      <Text style={{ color: textColor, fontSize: 13, fontWeight: "600" }}>
        {busy ? t("common.busy") : label}
      </Text>
    </Pressable>
  );
}

function AgentResultBadge({ agent, colors }: { agent: AgentReloadResult; colors: Colors }) {
  const { t } = useTranslation(messages);
  const label = agent.deferred
    ? t("accounts.agentDeferred")
    : agent.ok
      ? t("accounts.agentReloaded")
      : t("accounts.agentFailed");
  const color = agent.deferred
    ? colors.statusWarning
    : agent.ok
      ? colors.statusSuccess
      : colors.statusDanger;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      <Text style={{ color: colors.foreground, fontSize: 12 }} numberOfLines={1}>
        {agent.title?.trim() || agent.agentId}
      </Text>
      <Text style={{ color, fontSize: 11 }}>{label}</Text>
    </View>
  );
}

function ResultBanner({ result, colors }: { result: SwitchResult; colors: Colors }) {
  const { t } = useTranslation(messages);
  const tone = result.error && !result.ok ? colors.statusDanger : result.pending ? colors.statusWarning : colors.statusSuccess;
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        borderRadius: 12,
        padding: 12,
        gap: 8,
      }}
    >
      <Text style={{ color: tone, fontSize: 13, fontWeight: "600" }}>{result.message}</Text>
      {result.error ? (
        <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>{result.error}</Text>
      ) : null}
      {result.refreshedProviders.length > 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {t("accounts.refreshedProviders", { providers: result.refreshedProviders.join(", ") })}
        </Text>
      ) : null}
      {result.agents.length > 0 ? (
        <View style={{ gap: 5 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("accounts.agentsHeading")}
          </Text>
          {result.agents.map((agent) => (
            <View key={agent.agentId} style={{ gap: 2 }}>
              <AgentResultBadge agent={agent} colors={colors} />
              {agent.error ? (
                <Text style={{ color: agent.deferred ? colors.statusWarning : colors.statusDanger, fontSize: 11 }}>
                  {agent.error}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function AccountRewardStrip({
  account,
  reward,
  colors,
  onReload,
  onClaim,
  disabled,
}: {
  account: AccountInfo;
  reward?: AccountRewardState;
  colors: Colors;
  onReload(): void;
  onClaim(): void;
  disabled?: boolean;
}) {
  const { t, locale } = useTranslation(messages);
  if (!isRewardRegion(account.region)) return null;
  const status = reward?.status;
  const amount = status ? status.todayCredit || status.dailyCredit : 0;
  const canClaim = Boolean(status && status.active && !status.todayCheckedIn);
  const busy = Boolean(reward?.loading || reward?.claiming);
  const rawActivityName = status?.activityName?.trim();
  const title =
    rawActivityName && (isZhLocale(locale) || !hasCjk(rawActivityName))
      ? rawActivityName
      : account.region === "cn"
        ? t("rewards.cnTitle")
        : t("rewards.intlTitle");
  const iconColor = canClaim
    ? colors.accent
    : status?.todayCheckedIn
      ? colors.statusSuccess
      : colors.foregroundMuted;

  return (
    <View
      style={{
        backgroundColor: colors.surface2,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: colors.border,
        padding: 10,
        gap: 6,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, flexWrap: "wrap" }}>
          <Icon name="Gift" size={13} color={iconColor} />
          <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>{title}</Text>
          {reward?.error ? null : !status ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("rewards.loading")}</Text>
          ) : status.todayCheckedIn ? (
            <Text style={{ color: colors.statusSuccess, fontSize: 11, fontWeight: "600" }}>
              {t("rewards.claimedToday")}
            </Text>
          ) : canClaim ? (
            <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
              {t("rewards.claimable", { amount: formatCredits(amount) })}
            </Text>
          ) : (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {t("rewards.inactive")}
            </Text>
          )}
        </View>

        {reward?.error ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("rewards.retryAria", { name: account.nickname })}
            disabled={reward.loading || disabled}
            onPress={onReload}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              opacity: reward.loading || disabled ? 0.55 : 1,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600" }}>
              {reward.loading ? t("rewards.checking") : t("common.retry")}
            </Text>
          </Pressable>
        ) : status && canClaim ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("rewards.claimAria", {
              name: account.nickname,
              amount: formatCredits(amount),
            })}
            disabled={busy || disabled}
            onPress={onClaim}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 7,
              backgroundColor: colors.accent,
              opacity: busy || disabled ? 0.6 : 1,
            }}
          >
            <Text style={{ color: colors.accentForeground, fontSize: 11, fontWeight: "600" }}>
              {reward?.claiming
                ? t("rewards.claiming")
                : t("rewards.claimButton", { amount: formatCredits(amount) })}
            </Text>
          </Pressable>
        ) : status?.todayCheckedIn ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: colors.statusSuccess,
            }}
          >
            <Icon name="Check" size={12} color={colors.statusSuccess} />
            <Text style={{ color: colors.statusSuccess, fontSize: 11, fontWeight: "600" }}>
              {t("rewards.claimedBadge")}
            </Text>
          </View>
        ) : null}
      </View>

      {reward?.error ? (
        <Text style={{ color: colors.statusDanger, fontSize: 11, lineHeight: 16 }}>{reward.error}</Text>
      ) : status ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("rewards.streak", { days: status.streakDays })}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("rewards.cumulative", { days: status.cumulativeDays })}
          </Text>
          {status.totalCredits !== null ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {t("rewards.totalCredits", { amount: formatCredits(status.totalCredits) })}
            </Text>
          ) : null}
          {status.endTime ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {t("rewards.endsAt", { time: status.endTime })}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function AccountCard({
  account,
  reward,
  colors,
  busy,
  rewardDisabled,
  onSwitch,
  onRemove,
  onReloadReward,
  onClaimReward,
}: {
  account: AccountInfo;
  reward?: AccountRewardState;
  colors: Colors;
  busy: boolean;
  rewardDisabled?: boolean;
  onSwitch(): void;
  onRemove(): void;
  onReloadReward(): void;
  onClaimReward(): void;
}) {
  const { t, locale } = useTranslation(messages);
  const badgeColor = regionBadgeColor(account.region, colors);
  const showEnterpriseEndpoint = Boolean(
    account.enterpriseEndpoint &&
      account.enterpriseEndpoint.replace(/\/+$/, "").toLowerCase() !==
        `https://${account.domain}`.toLowerCase(),
  );
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: account.active ? colors.accent : colors.border,
        backgroundColor: colors.surface1,
        borderRadius: 12,
        padding: 14,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
          {account.nickname}
        </Text>
        {account.active ? (
          <View
            style={{
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: colors.accent,
            }}
          >
            <Text style={{ color: colors.accentForeground, fontSize: 10, fontWeight: "600" }}>
              {t("accounts.activeBadge")}
            </Text>
          </View>
        ) : null}
        <View
          style={{
            paddingHorizontal: 7,
            paddingVertical: 1,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: badgeColor,
          }}
        >
          <Text style={{ color: badgeColor, fontSize: 10 }}>{regionLabel(account.region, t)}</Text>
        </View>
        {!account.fromCcSwitch ? (
          <View
            style={{
              paddingHorizontal: 7,
              paddingVertical: 1,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 10 }}>
              {t("accounts.currentOnlyBadge")}
            </Text>
          </View>
        ) : null}
      </View>

      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
        {accountSubtitle(account, t("accounts.unknownDomain"))}
      </Text>
      {showEnterpriseEndpoint ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
          {t("accounts.enterpriseEndpoint", { url: account.enterpriseEndpoint ?? "" })}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {t("accounts.expiresAt", {
            date: formatDate(account.refreshExpiresAt, locale, t("common.unknown")),
          })}
        </Text>
        {account.authenticatedAt ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("accounts.signedInAt", {
              date: formatDate(account.authenticatedAt, locale, t("common.unknown")),
            })}
          </Text>
        ) : null}
      </View>

      <AccountRewardStrip
        account={account}
        reward={reward}
        colors={colors}
        onReload={onReloadReward}
        onClaim={onClaimReward}
        disabled={rewardDisabled}
      />

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {account.active ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {t("accounts.activeNote")}
          </Text>
        ) : (
          <>
            <ActionButton
              label={t("accounts.switchToAccount")}
              icon="LogIn"
              colors={colors}
              tone="accent"
              busy={busy}
              onPress={onSwitch}
            />
            {account.fromCcSwitch ? (
              <ActionButton
                label={t("accounts.remove")}
                colors={colors}
                tone="danger"
                disabled={busy}
                onPress={onRemove}
              />
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

function formatCountdown(expiresAt: number | null, nowMs: number): string {
  if (!expiresAt) return "";
  const remainingSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function isLoginTerminal(phase: LoginStatusResult["phase"] | undefined): boolean {
  return phase === "succeeded" || phase === "failed" || phase === "canceled" || phase === "expired";
}

function LoginAccountModal({
  open,
  colors,
  compact,
  defaultEnterpriseEndpoint,
  onClose,
  onLoginSucceeded,
}: {
  open: boolean;
  colors: Colors;
  compact: boolean;
  defaultEnterpriseEndpoint?: string | null;
  onClose(): void;
  onLoginSucceeded(result: LoginStatusResult): void;
}) {
  const { t, locale } = useTranslation(messages);
  const toast = useToast();
  const startLogin = useRpc(startAccountLoginRpc);
  const getLoginStatus = useRpc(getAccountLoginStatusRpc);
  const cancelLogin = useRpc(cancelAccountLoginRpc);

  const [region, setRegion] = useState<LoginRegion>("cn");
  const [enterpriseEndpoint, setEnterpriseEndpoint] = useState(defaultEnterpriseEndpoint ?? "");
  const [switchAfterLogin, setSwitchAfterLogin] = useState(true);
  const [starting, setStarting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [status, setStatus] = useState<LoginStatusResult | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [browserOpenNote, setBrowserOpenNote] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const mountedRef = useRef(true);
  const prevOpenRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const activePhaseRef = useRef<LoginStatusResult["phase"] | undefined>(undefined);
  const handledSessionIdRef = useRef<string | null>(null);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const rpcRef = useRef({ startLogin, getLoginStatus, cancelLogin });
  rpcRef.current = { startLogin, getLoginStatus, cancelLogin };
  const onSucceededRef = useRef(onLoginSucceeded);
  onSucceededRef.current = onLoginSucceeded;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const pendingId = activeSessionIdRef.current;
      if (pendingId && activePhaseRef.current !== "saving") {
        activeSessionIdRef.current = null;
        void rpcRef.current.cancelLogin({ sessionId: pendingId }).catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setEnterpriseEndpoint(defaultEnterpriseEndpoint ?? "");
      setStarting(false);
      setCanceling(false);
      setSessionId(null);
      setAuthUrl(null);
      setExpiresAt(null);
      setStatus(null);
      setLocalError(null);
      setBrowserOpenNote(null);
      setNowMs(Date.now());
      activeSessionIdRef.current = null;
      activePhaseRef.current = undefined;
      handledSessionIdRef.current = null;
    }
    prevOpenRef.current = open;
  }, [defaultEnterpriseEndpoint, open]);

  const phase = status?.phase;
  const terminal = isLoginTerminal(phase);
  const isWaiting = Boolean(sessionId && !terminal);

  useEffect(() => {
    activePhaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (!open || !sessionId || terminal) return;
    let stopped = false;
    let polling = false;

    const poll = async () => {
      if (stopped || polling) return;
      polling = true;
      try {
        const res = await rpcRef.current.getLoginStatus({ sessionId });
        if (stopped || !mountedRef.current) return;
        setStatus(res);
        activePhaseRef.current = res.phase;
        if (res.phase === "succeeded") {
          activeSessionIdRef.current = null;
          if (handledSessionIdRef.current !== sessionId) {
            handledSessionIdRef.current = sessionId;
            onSucceededRef.current(res);
          }
        } else if (isLoginTerminal(res.phase)) {
          activeSessionIdRef.current = null;
        }
      } catch {
        // Keep polling on transient RPC hiccups until session times out or is canceled.
      } finally {
        polling = false;
      }
    };

    const pollTimer = setInterval(() => {
      void poll();
    }, 1500);
    const tickTimer = setInterval(() => {
      if (mountedRef.current) setNowMs(Date.now());
    }, 1000);

    return () => {
      stopped = true;
      clearInterval(pollTimer);
      clearInterval(tickTimer);
    };
  }, [open, sessionId, terminal]);

  const handleClose = useCallback(async () => {
    const pendingId = activeSessionIdRef.current;
    if (pendingId && activePhaseRef.current !== "saving") {
      activeSessionIdRef.current = null;
      setCanceling(true);
      try {
        await rpcRef.current.cancelLogin({ sessionId: pendingId });
      } catch {
        // Best-effort cancellation.
      } finally {
        if (mountedRef.current) setCanceling(false);
      }
    }
    onClose();
  }, [onClose]);

  const handleOpenBrowser = useCallback(async (url: string) => {
    try {
      await openExternalUrl(url);
      if (mountedRef.current) setBrowserOpenNote(null);
    } catch {
      if (mountedRef.current) {
        setBrowserOpenNote(t("login.browserFallback"));
      }
    }
  }, [t]);

  const handleCopyUrl = useCallback(async (url: string) => {
    try {
      await copyText(url);
      toastRef.current.show(t("login.copied"), { variant: "success" });
    } catch (error) {
      toastRef.current.error(error instanceof Error ? error.message : t("login.copyFailed"));
    }
  }, [t]);

  const handleStart = useCallback(async () => {
    setStarting(true);
    setLocalError(null);
    setBrowserOpenNote(null);
    setStatus(null);
    setSessionId(null);
    setAuthUrl(null);
    setExpiresAt(null);
    handledSessionIdRef.current = null;
    try {
      const res = await rpcRef.current.startLogin({
        region,
        switchAfterLogin,
        ...(region === "enterprise" ? { enterpriseEndpoint: enterpriseEndpoint.trim() } : {}),
      });
      if (!mountedRef.current) {
        if (res.sessionId) {
          void rpcRef.current.cancelLogin({ sessionId: res.sessionId }).catch(() => undefined);
        }
        return;
      }
      if (!res.ok || !res.sessionId || !res.authUrl) {
        setLocalError(res.error ?? t("login.urlFailed"));
        return;
      }
      activeSessionIdRef.current = res.sessionId;
      activePhaseRef.current = "waiting_browser";
      setSessionId(res.sessionId);
      setAuthUrl(res.authUrl);
      setExpiresAt(res.expiresAt);
      setNowMs(Date.now());
      await handleOpenBrowser(res.authUrl);
    } catch (error) {
      if (!mountedRef.current) return;
      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }, [enterpriseEndpoint, handleOpenBrowser, region, switchAfterLogin]);

  const countdown = formatCountdown(expiresAt, nowMs);
  const regionBadgeText = regionLabel(region, t);
  const badgeColor = regionBadgeColor(region, colors);

  const regionRows: ReadonlyArray<
    ReadonlyArray<{ id: LoginRegion; title: string; host: string; accent: string }>
  > = [
    [
      { id: "cn", title: t("login.cnTitle"), host: "www.codebuddy.cn", accent: colors.accent },
      { id: "intl", title: t("login.intlTitle"), host: "www.codebuddy.ai", accent: colors.statusWarning },
    ],
    [
      {
        id: "enterprise",
        title: t("login.enterpriseTitle"),
        host: t("login.enterpriseHost"),
        accent: colors.statusSuccess,
      },
      { id: "ioa", title: t("login.ioaTitle"), host: t("login.ioaHost"), accent: colors.foreground },
    ],
  ];

  const waitingMessage =
    status?.message && (isZhLocale(locale) || !hasCjk(status.message))
      ? status.message
      : phase === "saving"
        ? t("login.saving")
        : phase === "fetching_account"
          ? t("login.waitingAccount")
          : t("login.waitingBrowser");
  const terminalMessage =
    status?.message && (isZhLocale(locale) || !hasCjk(status.message))
      ? status.message
      : phase === "canceled"
        ? t("login.canceled")
        : phase === "expired"
          ? t("login.expired")
          : t("login.incomplete");

  return (
    <Modal
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) void handleClose();
      }}
      title={t("login.title")}
    >
      <Modal.Content>
        {!sessionId ? (
          <View style={{ gap: 14 }}>
            <View style={{ gap: 8 }}>
              <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                {t("login.selectRegion")}
              </Text>
              <View style={{ gap: 8 }}>
                {regionRows.map((row, rowIndex) => (
                  <View
                    key={rowIndex}
                    style={{ flexDirection: compact ? "column" : "row", gap: 8 }}
                  >
                    {row.map((item) => {
                      const selected = region === item.id;
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: selected }}
                          accessibilityLabel={`${item.title} ${item.host}`}
                          onPress={() => {
                            setRegion(item.id);
                            setLocalError(null);
                          }}
                          style={{
                            ...(compact ? {} : { flex: 1 }),
                            borderWidth: 1,
                            borderColor: selected ? item.accent : colors.border,
                            backgroundColor: colors.surface1,
                            borderRadius: 10,
                            padding: 12,
                            gap: 4,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <Text
                              style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}
                            >
                              {item.title}
                            </Text>
                            <View
                              style={{
                                width: 16,
                                height: 16,
                                borderRadius: 8,
                                borderWidth: 2,
                                borderColor: selected ? item.accent : colors.border,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              {selected ? (
                                <View
                                  style={{
                                    width: 8,
                                    height: 8,
                                    borderRadius: 4,
                                    backgroundColor: item.accent,
                                  }}
                                />
                              ) : null}
                            </View>
                          </View>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                            {item.host}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ))}
              </View>
            </View>

            {region === "enterprise" ? (
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("login.enterpriseLabel")}
                </Text>
                <TextInput
                  value={enterpriseEndpoint}
                  onChangeText={(text) => {
                    setEnterpriseEndpoint(text);
                    if (localError) setLocalError(null);
                  }}
                  placeholder={t("login.enterprisePlaceholder")}
                  placeholderTextColor={colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    borderRadius: 9,
                    paddingHorizontal: 11,
                    paddingVertical: 9,
                    fontSize: 13,
                  }}
                />
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  {t("login.enterpriseHint")}
                </Text>
              </View>
            ) : null}

            {region === "ioa" ? (
              <View
                style={{
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface2,
                  borderRadius: 9,
                  padding: 10,
                }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  {t("login.ioaHint")}
                </Text>
              </View>
            ) : null}

            {region === "intl" ? (
              <View
                style={{
                  borderWidth: 1,
                  borderColor: colors.statusWarning,
                  backgroundColor: colors.surface2,
                  borderRadius: 9,
                  padding: 10,
                }}
              >
                <Text style={{ color: colors.statusWarning, fontSize: 11, lineHeight: 16 }}>
                  {t("login.intlHint")}
                </Text>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: switchAfterLogin }}
              accessibilityLabel={t("login.switchAfterLogin")}
              onPress={() => setSwitchAfterLogin((prev) => !prev)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingVertical: 4,
              }}
            >
              <View
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 5,
                  borderWidth: 1,
                  borderColor: switchAfterLogin ? colors.accent : colors.border,
                  backgroundColor: switchAfterLogin ? colors.accent : colors.surface1,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {switchAfterLogin ? (
                  <Icon name="Check" size={12} color={colors.accentForeground} />
                ) : null}
              </View>
              <Text style={{ color: colors.foreground, fontSize: 13 }}>
                {t("login.switchAfterLogin")}
              </Text>
            </Pressable>

            {localError ? (
              <View
                style={{
                  borderWidth: 1,
                  borderColor: colors.statusDanger,
                  backgroundColor: colors.surface2,
                  borderRadius: 9,
                  padding: 10,
                }}
              >
                <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                  {localError}
                </Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <ActionButton
                label={t("common.cancel")}
                colors={colors}
                disabled={starting}
                onPress={() => void handleClose()}
              />
              <ActionButton
                label={starting ? t("login.starting") : t("login.start")}
                icon="LogIn"
                colors={colors}
                tone="accent"
                busy={starting}
                onPress={() => void handleStart()}
              />
            </View>
          </View>
        ) : isWaiting ? (
          <View style={{ gap: 14 }}>
            <View
              style={{
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                borderRadius: 10,
                padding: 12,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 1,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: badgeColor,
                    }}
                  >
                    <Text style={{ color: badgeColor, fontSize: 10 }}>{regionBadgeText}</Text>
                  </View>
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                    {waitingMessage}
                  </Text>
                </View>
                {countdown ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                    {t("login.remaining", { time: countdown })}
                  </Text>
                ) : null}
              </View>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                {t("login.waitingHint")}
              </Text>
            </View>

            {browserOpenNote ? (
              <Text style={{ color: colors.statusWarning, fontSize: 11, lineHeight: 16 }}>
                {browserOpenNote}
              </Text>
            ) : null}

            {authUrl ? (
              <View style={{ gap: 8 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <ActionButton
                    label={t("login.openInBrowser")}
                    icon="ExternalLink"
                    colors={colors}
                    tone="accent"
                    onPress={() => void handleOpenBrowser(authUrl)}
                  />
                  <ActionButton
                    label={t("login.copyLink")}
                    icon="Copy"
                    colors={colors}
                    onPress={() => void handleCopyUrl(authUrl)}
                  />
                </View>
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface2,
                    borderRadius: 8,
                    padding: 8,
                  }}
                >
                  <Text
                    selectable
                    numberOfLines={2}
                    style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}
                  >
                    {authUrl}
                  </Text>
                </View>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <ActionButton
                label={t("login.cancelLogin")}
                colors={colors}
                tone="danger"
                busy={canceling}
                disabled={phase === "saving"}
                onPress={() => void handleClose()}
              />
            </View>
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            <View
              style={{
                borderWidth: 1,
                borderColor: phase === "canceled" ? colors.border : colors.statusDanger,
                backgroundColor: colors.surface2,
                borderRadius: 10,
                padding: 12,
                gap: 4,
              }}
            >
              <Text
                style={{
                  color: phase === "canceled" ? colors.foreground : colors.statusDanger,
                  fontSize: 13,
                  fontWeight: "600",
                }}
              >
                {terminalMessage}
              </Text>
              {status?.error ? (
                <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                  {status.error}
                </Text>
              ) : null}
            </View>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <ActionButton
                label={t("common.close")}
                colors={colors}
                onPress={() => void handleClose()}
              />
              <ActionButton
                label={starting ? t("login.starting") : t("login.retryLogin")}
                icon="RotateCcw"
                colors={colors}
                tone="accent"
                busy={starting}
                onPress={() => void handleStart()}
              />
            </View>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

export function AccountsSection({
  theme,
  layout,
  loginTrigger = 0,
}: {
  theme: PluginScreenProps["theme"];
  layout: PluginScreenProps["layout"];
  loginTrigger?: number;
}) {
  const { t } = useTranslation(messages);
  const colors = theme.colors;
  const toast = useToast();
  const listAccounts = useRpc(listAccountsRpc);
  const switchRpc = useRpc(switchAccountRpc);
  const refreshRpc = useRpc(refreshAgentsRpc);
  const syncRpc = useRpc(syncAccountsRpc);
  const removeRpc = useRpc(removeAccountRpc);
  const unshadowRpc = useRpc(unshadowProviderRpc);
  const statusRpc = useRpc(rewardStatusRpc);
  const claimRpc = useRpc(rewardClaimRpc);

  const [state, setState] = useState<AccountsState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [unshadowing, setUnshadowing] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<AccountInfo | null>(null);
  const [lastResult, setLastResult] = useState<SwitchResult | null>(null);
  const [rewardsByKey, setRewardsByKey] = useState<Record<string, AccountRewardState>>({});
  const [claimingAll, setClaimingAll] = useState(false);
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const mountedRef = useRef(true);
  const lastLoginTriggerRef = useRef(0);
  const loadedRewardKeysRef = useRef<Set<string>>(new Set());
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const rpcRef = useRef({ listAccounts, switchRpc, refreshRpc, syncRpc, removeRpc, unshadowRpc, statusRpc, claimRpc });
  rpcRef.current = { listAccounts, switchRpc, refreshRpc, syncRpc, removeRpc, unshadowRpc, statusRpc, claimRpc };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAccountReward = useCallback(async (account: AccountInfo) => {
    if (!isRewardRegion(account.region)) return;
    loadedRewardKeysRef.current.add(account.key);
    setRewardsByKey((prev) => ({
      ...prev,
      [account.key]: { ...prev[account.key], loading: true, claiming: prev[account.key]?.claiming ?? false, error: undefined },
    }));
    try {
      const result = await rpcRef.current.statusRpc({ edition: account.region, accountKey: account.key });
      if (!mountedRef.current) return;
      setRewardsByKey((prev) => ({
        ...prev,
        [account.key]: {
          ...prev[account.key],
          loading: false,
          claiming: false,
          status: result.ok ? result.status : prev[account.key]?.status,
          error: result.ok ? undefined : (result.error ?? t("rewards.queryFailed")),
        },
      }));
    } catch (error) {
      if (!mountedRef.current) return;
      setRewardsByKey((prev) => ({
        ...prev,
        [account.key]: {
          ...prev[account.key],
          loading: false,
          claiming: false,
          error: error instanceof Error ? error.message : String(error),
        },
      }));
    }
  }, [t]);

  const loadRewardsForAccounts = useCallback(
    (accountsList: AccountInfo[], force = false) => {
      for (const account of accountsList) {
        if (!isRewardRegion(account.region)) continue;
        if (!force && loadedRewardKeysRef.current.has(account.key)) continue;
        void loadAccountReward(account);
      }
    },
    [loadAccountReward],
  );

  const load = useCallback(
    async (silent = false, forceRewards = false) => {
      if (!silent) setLoading(true);
      try {
        const next = await rpcRef.current.listAccounts({});
        if (!mountedRef.current) return;
        setState(next);
        setLoadError(next.error ?? null);
        loadRewardsForAccounts(next.accounts, forceRewards);
      } catch (error) {
        if (!mountedRef.current) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    },
    [loadRewardsForAccounts],
  );

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      void load(true);
    }, 4000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (loginTrigger > 0 && loginTrigger !== lastLoginTriggerRef.current) {
      lastLoginTriggerRef.current = loginTrigger;
      setLoginModalOpen(true);
    }
  }, [loginTrigger]);

  const handleLoginSucceeded = useCallback(
    async (result: LoginStatusResult) => {
      setLoginModalOpen(false);
      if (result.switchResult) {
        setLastResult(result.switchResult);
      }
      toastRef.current.show(result.message, {
        variant: result.switchResult?.pending ? "warning" : result.error ? "warning" : "success",
      });
      await load(true);
      if (result.account) {
        void loadAccountReward(result.account);
      }
    },
    [load, loadAccountReward],
  );

  const claimAccountReward = useCallback(
    async (account: AccountInfo, silentToast = false): Promise<"claimed" | "already" | "failed"> => {
      if (!isRewardRegion(account.region)) return "failed";
      setRewardsByKey((prev) => ({
        ...prev,
        [account.key]: { ...prev[account.key], loading: false, claiming: true, error: undefined },
      }));
      try {
        const result = await rpcRef.current.claimRpc({ edition: account.region, accountKey: account.key });
        if (!mountedRef.current) return "failed";
        setRewardsByKey((prev) => ({
          ...prev,
          [account.key]: { ...prev[account.key], claiming: false },
        }));
        let outcome: "claimed" | "already" | "failed" = "failed";
        if (result.ok && result.claimed) {
          outcome = "claimed";
          if (!silentToast) {
            const credit = result.credit ?? result.dailyCredit ?? 0;
            toastRef.current.show(
              credit > 0
                ? t("rewards.claimedToast", {
                    name: account.nickname,
                    amount: formatCredits(credit),
                  })
                : t("rewards.claimedToastNoAmount", { name: account.nickname }),
              { variant: "success" },
            );
          }
        } else if (result.ok && result.alreadyCheckedIn) {
          outcome = "already";
          if (!silentToast) {
            toastRef.current.show(
              result.message ?? t("rewards.alreadyToast", { name: account.nickname }),
              { variant: "info" },
            );
          }
        } else {
          if (!silentToast) {
            toastRef.current.error(
              result.error ?? t("rewards.failedToast", { name: account.nickname }),
            );
          }
          setRewardsByKey((prev) => ({
            ...prev,
            [account.key]: { ...prev[account.key], error: result.error ?? t("rewards.claimFailed") },
          }));
        }
        await loadAccountReward(account);
        return outcome;
      } catch (error) {
        if (!mountedRef.current) return "failed";
        const message = error instanceof Error ? error.message : String(error);
        setRewardsByKey((prev) => ({
          ...prev,
          [account.key]: { ...prev[account.key], claiming: false, error: message },
        }));
        if (!silentToast) toastRef.current.error(message);
        return "failed";
      }
    },
    [loadAccountReward, t],
  );

  const handleRefreshAll = useCallback(async () => {
    await load(false, true);
  }, [load]);

  const handleSwitch = useCallback(
    async (account: AccountInfo) => {
      setSwitchingKey(account.key);
      setLastResult(null);
      try {
        const result = await rpcRef.current.switchRpc({ key: account.key });
        if (!mountedRef.current) return;
        setLastResult(result);
        if (result.ok) {
          toastRef.current.show(result.message, {
            variant: result.pending ? "warning" : result.error ? "warning" : "success",
          });
        } else {
          toastRef.current.error(result.error ?? result.message);
        }
        await load(true);
      } catch (error) {
        if (!mountedRef.current) return;
        const message = error instanceof Error ? error.message : String(error);
        setLastResult({
          ok: false,
          message: t("accounts.switchFailed"),
          error: message,
          currentKey: state?.currentKey ?? null,
          refreshedProviders: [],
          agents: [],
          pending: false,
        });
        toastRef.current.error(message);
      } finally {
        if (mountedRef.current) setSwitchingKey(null);
      }
    },
    [load, state?.currentKey, t],
  );

  const handleRefreshAgents = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await rpcRef.current.refreshRpc({});
      if (!mountedRef.current) return;
      setLastResult(result);
      if (result.ok) toastRef.current.show(result.message, { variant: result.pending ? "warning" : "success" });
      else toastRef.current.error(result.error ?? result.message);
      await load(true);
    } catch (error) {
      if (!mountedRef.current) return;
      toastRef.current.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [load]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await rpcRef.current.syncRpc({});
      if (!mountedRef.current) return;
      if (result.ok) {
        toastRef.current.show(result.message, { variant: "success" });
      } else {
        toastRef.current.error(result.error ?? result.message);
      }
      await load(true);
      if (result.ok && state?.currentKey) {
        const currentAccount = state.accounts.find((a) => a.key === state.currentKey);
        if (currentAccount) void loadAccountReward(currentAccount);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      toastRef.current.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  }, [load, loadAccountReward, state?.accounts, state?.currentKey]);

  const handleUnshadow = useCallback(async () => {
    setUnshadowing(true);
    try {
      const result = await rpcRef.current.unshadowRpc({});
      if (!mountedRef.current) return;
      if (result.ok) {
        toastRef.current.show(t("accounts.unshadowSuccess"), { variant: "success" });
      } else {
        toastRef.current.error(result.error ?? t("accounts.unshadowFailed"));
      }
      await load(true);
    } catch (error) {
      if (!mountedRef.current) return;
      toastRef.current.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) setUnshadowing(false);
    }
  }, [load, t]);

  const confirmRemove = useCallback(async () => {
    const account = pendingRemove;
    if (!account) return;
    setPendingRemove(null);
    setRemovingKey(account.key);
    try {
      const result = await rpcRef.current.removeRpc({ key: account.key });
      if (!mountedRef.current) return;
      if (result.ok) toastRef.current.show(result.message, { variant: "success" });
      else toastRef.current.error(result.error ?? result.message);
      await load(true);
    } catch (error) {
      if (!mountedRef.current) return;
      toastRef.current.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) setRemovingKey(null);
    }
  }, [load, pendingRemove]);

  const accounts = state?.accounts ?? [];
  const busy = switchingKey !== null;
  const claimableAccounts = accounts.filter((account) => {
    if (!isRewardRegion(account.region)) return false;
    const status = rewardsByKey[account.key]?.status;
    return Boolean(status && status.active && !status.todayCheckedIn);
  });

  const handleClaimAll = useCallback(async () => {
    if (claimableAccounts.length === 0) return;
    setClaimingAll(true);
    let claimedCount = 0;
    let alreadyCount = 0;
    let failedCount = 0;
    try {
      for (const account of claimableAccounts) {
        const outcome = await claimAccountReward(account, true);
        if (outcome === "claimed") claimedCount += 1;
        else if (outcome === "already") alreadyCount += 1;
        else failedCount += 1;
      }
      if (!mountedRef.current) return;
      const parts: string[] = [];
      if (claimedCount > 0) parts.push(t("accounts.claimAllClaimed", { count: claimedCount }));
      if (alreadyCount > 0) parts.push(t("accounts.claimAllAlready", { count: alreadyCount }));
      if (failedCount > 0) parts.push(t("accounts.claimAllFailed", { count: failedCount }));
      toastRef.current.show(parts.join(", ") || t("accounts.claimAllNone"), {
        variant: failedCount > 0 ? "warning" : "success",
      });
    } finally {
      if (mountedRef.current) setClaimingAll(false);
    }
  }, [claimAccountReward, claimableAccounts, t]);

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}>
            {t("accounts.title")}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {t("accounts.description")}
          </Text>
        </View>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton
            label={t("accounts.signIn")}
            icon="UserPlus"
            colors={colors}
            tone="accent"
            onPress={() => setLoginModalOpen(true)}
          />
          {claimableAccounts.length > 0 ? (
            <ActionButton
              label={
                claimableAccounts.length > 1
                  ? t("accounts.claimAllCount", { count: claimableAccounts.length })
                  : t("accounts.claimDaily")
              }
              icon="Gift"
              colors={colors}
              tone="accent"
              busy={claimingAll}
              onPress={() => void handleClaimAll()}
            />
          ) : null}
          <ActionButton
            label={refreshing ? t("accounts.reloadingAgents") : t("accounts.reloadAgents")}
            icon="RefreshCw"
            colors={colors}
            busy={refreshing}
            onPress={() => void handleRefreshAgents()}
          />
          <ActionButton
            label={syncing ? t("accounts.syncingCurrent") : t("accounts.syncCurrent")}
            icon="Save"
            colors={colors}
            busy={syncing}
            onPress={() => void handleSync()}
          />
          <ActionButton
            label={t("common.refresh")}
            icon="RotateCcw"
            colors={colors}
            busy={loading}
            onPress={() => void handleRefreshAll()}
          />
        </View>
      </View>

      {state ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            borderRadius: 12,
            padding: 12,
            gap: 4,
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {t("accounts.currentAccount", {
              name: state.currentNickname ?? t("accounts.notSignedIn"),
            })}
            {state.currentDomain ? ` (${state.currentDomain})` : ""}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} selectable>
            {t("accounts.authFile", { path: state.authPath || t("common.unknown") })}
          </Text>
          {state.providers.length > 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {t("accounts.providersList", { providers: state.providers.join(", ") })}
            </Text>
          ) : null}
        </View>
      ) : null}

      {state?.providerShadowed ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.statusWarning,
            backgroundColor: colors.surface1,
            borderRadius: 12,
            padding: 12,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <Icon name="AlertTriangle" size={16} color={colors.statusWarning} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: colors.statusWarning, fontSize: 13, fontWeight: "600" }}>
                {t("accounts.shadowedTitle")}
              </Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {t("accounts.shadowedBody", {
                  extends: state.shadowedProviderExtends ?? "acp",
                })}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <ActionButton
              label={unshadowing ? t("accounts.unshadowing") : t("accounts.unshadowAction")}
              icon="Wrench"
              colors={colors}
              tone="accent"
              busy={unshadowing}
              onPress={() => void handleUnshadow()}
            />
          </View>
        </View>
      ) : null}

      {loadError ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.statusDanger,
            backgroundColor: colors.surface1,
            borderRadius: 12,
            padding: 12,
          }}
        >
          <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>{loadError}</Text>
        </View>
      ) : null}

      {lastResult ? <ResultBanner result={lastResult} colors={colors} /> : null}

      {!state && loading ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("accounts.loading")}</Text>
      ) : null}

      {state && accounts.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {t("accounts.empty")}
        </Text>
      ) : null}

      {accounts.map((account) => (
        <AccountCard
          key={account.key}
          account={account}
          reward={rewardsByKey[account.key]}
          colors={colors}
          busy={busy || removingKey !== null}
          rewardDisabled={claimingAll}
          onSwitch={() => void handleSwitch(account)}
          onRemove={() => setPendingRemove(account)}
          onReloadReward={() => void loadAccountReward(account)}
          onClaimReward={() => void claimAccountReward(account)}
        />
      ))}

      <LoginAccountModal
        open={loginModalOpen}
        colors={colors}
        compact={layout.compact}
        defaultEnterpriseEndpoint={state?.savedEnterpriseEndpoint}
        onClose={() => setLoginModalOpen(false)}
        onLoginSucceeded={(result) => void handleLoginSucceeded(result)}
      />

      <Modal
        open={pendingRemove !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        title={t("accounts.removeTitle")}
      >
        <Modal.Content>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
            {t("accounts.removeBody", { name: pendingRemove?.nickname ?? "" })}
          </Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
            <ActionButton
              label={t("common.cancel")}
              colors={colors}
              onPress={() => setPendingRemove(null)}
            />
            <ActionButton
              label={t("accounts.confirmRemove")}
              colors={colors}
              tone="danger"
              onPress={() => void confirmRemove()}
            />
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
