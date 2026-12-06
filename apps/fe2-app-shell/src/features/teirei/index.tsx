// 定例 Meeting feature — composition (featureModules.tsx) 向けの公開面。
export { teireiRoutes, teireiNav } from "./module.tsx";
export type { TeireiSourceRoute, TeireiNavEntry } from "./module.tsx";
export { TeireiProvider, TeireiApiProvider, useTeireiApi, createTeireiApi } from "./TeireiProvider.tsx";
export type { TeireiApi } from "./TeireiProvider.tsx";
