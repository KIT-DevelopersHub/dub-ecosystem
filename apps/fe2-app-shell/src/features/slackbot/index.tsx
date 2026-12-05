// Slack bot feature — composition (featureModules.tsx) 向けの公開面。
export { slackBotRoutes, slackBotNav } from "./module.tsx";
export type { SlackBotSourceRoute, SlackBotNavEntry } from "./module.tsx";
export { SlackBotProvider, SlackBotApiProvider, useSlackBotApi, createSlackBotApi } from "./SlackBotProvider.tsx";
export type { SlackBotApi } from "./SlackBotProvider.tsx";
