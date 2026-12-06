// Slack bot FeatureModule source (FE2 ローカル feature)。composition が SlackBotProvider で包み、
// withAppAccessGate が app:slackbot:view を各ルート/タイルに AND する。
// 未公開アプリ (releaseGate PUBLISHED_APPS 外) なので admin 以外はランチャーでグレー表示。
import type { ComponentType } from "react";
import type { IconName } from "@dub/ui";
import { SlackBotScreen } from "./SlackBotScreen.tsx";

export interface SlackBotSourceRoute {
  path: string;
  lazy: () => Promise<{ Component: ComponentType }>;
  auth: "required" | "public";
}
export interface SlackBotNavEntry {
  label: string;
  path: string;
  icon: IconName;
}

export const slackBotRoutes: SlackBotSourceRoute[] = [
  { path: "/slack-bot", lazy: () => Promise.resolve({ Component: SlackBotScreen }), auth: "required" },
];

export const slackBotNav: SlackBotNavEntry[] = [{ label: "Slack bot", path: "/slack-bot", icon: "megaphone" }];
