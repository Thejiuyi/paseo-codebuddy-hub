import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { TurnCredits } from "../shared/timeline.ts";
import { messages } from "./i18n";

function formatCredits(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

export function CodeBuddyTurnCreditsRow({ item, theme }: PluginTimelineItemProps<TurnCredits>) {
  const { t } = useTranslation(messages);
  const row = item.data;
  const creditsText =
    row.credits === null
      ? !row.note || row.note === "本轮积分未上报" || row.note === "Credits not reported"
        ? t("timeline.unreported")
        : row.note
      : t("timeline.credits", { value: formatCredits(row.credits) });
  const details = [
    row.calls > 0 ? t("timeline.calls", { count: row.calls }) : null,
    row.model,
    row.status === "failed"
      ? t("timeline.failed")
      : row.status === "canceled"
        ? t("timeline.canceled")
        : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 4 }}>
      <View
        style={{
          width: 5,
          height: 5,
          borderRadius: 3,
          backgroundColor: theme.colors.foregroundMuted,
        }}
      />
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 11,
          flexShrink: 1,
          fontVariant: ["tabular-nums"],
        }}
      >
        {`${t("timeline.prefix")} ${creditsText}${details ? ` · ${details}` : ""}`}
      </Text>
    </View>
  );
}
