import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CodeBuddyTurnCreditsRow } from "./client/timeline";
import { TURN_CREDITS_KIND, TurnCreditsSchema } from "./shared/timeline";

export default function contribute(client: PluginClientContext) {
  const removeTimeline = client.addTimelineRenderer({
    kind: TURN_CREDITS_KIND,
    version: 1,
    schema: TurnCreditsSchema,
    Component: CodeBuddyTurnCreditsRow,
  });

  return () => {
    removeTimeline();
  };
}
