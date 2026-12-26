import { z } from "zod";

export const TURN_CREDITS_KIND = "codebuddy-turn-credits";

export const TurnCreditsSchema = z.object({
  credits: z.number().finite().nullable(),
  calls: z.number().int().nonnegative(),
  model: z.string().optional(),
  status: z.enum(["completed", "failed", "canceled"]),
  note: z.string().optional(),
});

export type TurnCredits = z.infer<typeof TurnCreditsSchema>;
