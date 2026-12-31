import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { discover, fetchReport } from "./server/codebuddy.ts";
import { collectTurnCredits, noteTurnStart } from "./server/turn-credits.ts";
import { createCodeBuddyProvider } from "./server/workbuddy-provider.ts";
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

  const removeTurnBeforeHook = server.addHook(
    "agent.turn.before",
    async ({ agent }, { paseo }) => {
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
    },
  );

  return () => {
    removeTurnBeforeHook();
    removeTurnAfterHook();
  };
}
