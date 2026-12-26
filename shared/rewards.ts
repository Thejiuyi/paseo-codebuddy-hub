import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RewardEditionSchema = z.enum(["cn", "intl"]);

export const RewardStatusSchema = z.object({
  edition: RewardEditionSchema,
  activityName: z.string().nullable(),
  themeName: z.string().nullable(),
  active: z.boolean(),
  todayCheckedIn: z.boolean(),
  dailyCredit: z.number().nonnegative(),
  todayCredit: z.number().nonnegative(),
  streakDays: z.number().int().nonnegative(),
  cumulativeDays: z.number().int().nonnegative(),
  totalCredits: z.number().nullable(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  claimButtonText: z.string().nullable(),
});

export const RewardStatusResultSchema = z.object({
  ok: z.boolean(),
  status: RewardStatusSchema.optional(),
  error: z.string().optional(),
});

export const RewardClaimResultSchema = z.object({
  ok: z.boolean(),
  claimed: z.boolean().optional(),
  alreadyCheckedIn: z.boolean().optional(),
  credit: z.number().optional(),
  dailyCredit: z.number().optional(),
  bonusCredit: z.number().optional(),
  streakDays: z.number().optional(),
  cumulativeDays: z.number().optional(),
  message: z.string().optional(),
  error: z.string().optional(),
});

export const rewardStatusRpc = defineRpc({
  name: "workbuddy.rewards.status",
  input: z.object({ edition: RewardEditionSchema, accountKey: z.string().optional() }),
  output: RewardStatusResultSchema,
});

export const rewardClaimRpc = defineRpc({
  name: "workbuddy.rewards.claim",
  input: z.object({ edition: RewardEditionSchema, accountKey: z.string().optional() }),
  output: RewardClaimResultSchema,
});

export type RewardEdition = z.infer<typeof RewardEditionSchema>;
export type RewardStatus = z.infer<typeof RewardStatusSchema>;
export type RewardStatusResult = z.infer<typeof RewardStatusResultSchema>;
export type RewardClaimResult = z.infer<typeof RewardClaimResultSchema>;
