// 定例 Meeting FeatureModule source (FE2 ローカル feature)。composition が TeireiProvider で包み、
// withAppAccessGate が app:teirei:view を各ルート/タイルに AND する。
// 未公開アプリ (releaseGate PUBLISHED_APPS 外) なので admin 以外はランチャーでグレー表示。
import type { ComponentType } from "react";
import type { IconName } from "@dub/ui";
import { TeireiScreen } from "./TeireiScreen.tsx";

export interface TeireiSourceRoute {
  path: string;
  lazy: () => Promise<{ Component: ComponentType }>;
  auth: "required" | "public";
}
export interface TeireiNavEntry {
  label: string;
  path: string;
  icon: IconName;
}

export const teireiRoutes: TeireiSourceRoute[] = [
  { path: "/teirei", lazy: () => Promise.resolve({ Component: TeireiScreen }), auth: "required" },
];

export const teireiNav: TeireiNavEntry[] = [{ label: "定例 Meeting", path: "/teirei", icon: "users" }];
