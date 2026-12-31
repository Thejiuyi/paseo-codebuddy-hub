import { defineTranslations } from "@getpaseo/plugin/client";

export function isZhLocale(locale: string | undefined): boolean {
  return Boolean(locale && /^zh\b/i.test(locale));
}

const en = {
  timeline: {
    prefix: "CodeBuddy turn",
    unreported: "Credits not reported",
    credits: "{{value}} credits",
    calls: "{{count}} model calls",
    calls_one: "{{count}} model call",
    failed: "Failed",
    canceled: "Canceled",
  },
};

const zhCN: typeof en = {
  timeline: {
    prefix: "CodeBuddy 本轮",
    unreported: "本轮积分未上报",
    credits: "{{value}} 积分",
    calls: "{{count}} 次模型调用",
    calls_one: "{{count}} 次模型调用",
    failed: "失败",
    canceled: "已取消",
  },
};

export const messages = defineTranslations({
  resources: {
    en,
    "zh-CN": zhCN,
    zh: zhCN,
  },
});
