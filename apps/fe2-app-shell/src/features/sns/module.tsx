// SNS投稿 FeatureModule source (FE2 ローカル feature)。composition が SnsProvider で包み、
// withAppAccessGate が app:sns:view を各ルート/タイルに AND する。
// 未公開アプリ (releaseGate PUBLISHED_APPS 外) なので admin 以外はランチャーでグレー表示。
import type { ComponentType } from "react";
import type { IconName } from "@dub/ui";
import { SnsScreen } from "./SnsScreen.tsx";

export interface SnsSourceRoute {
  path: string;
  lazy: () => Promise<{ Component: ComponentType }>;
  auth: "required" | "public";
}
export interface SnsNavEntry {
  label: string;
  path: string;
  icon: IconName;
}

export const snsRoutes: SnsSourceRoute[] = [
  { path: "/sns", lazy: () => Promise.resolve({ Component: SnsScreen }), auth: "required" },
];

export const snsNav: SnsNavEntry[] = [{ label: "SNS投稿", path: "/sns", icon: "megaphone" }];
