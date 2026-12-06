// Slack bot の api アダプタと runtime provider。イベントの中のアプリなので、ボットの読み書きは
// /api/v1/chat/events/:eventId/slack-bots (パスは @dub/types slackBot.slackBotsPath が SoT) → gateway → chat-service。
// 投稿先の候補だけは Slack ワークスペース単位 (/api/v1/chat/slack-bots/channels)。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { slackBot } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";

export interface SlackBotApi {
  list(eventId: string): Promise<slackBot.ListSlackBotsResponse>;
  channels(): Promise<slackBot.ListSlackBotChannelsResponse>;
  create(eventId: string, body: slackBot.CreateSlackBotRequest): Promise<slackBot.SlackBot>;
  update(eventId: string, id: string, body: slackBot.UpdateSlackBotRequest): Promise<slackBot.SlackBot>;
  remove(eventId: string, id: string): Promise<void>;
  send(eventId: string, id: string): Promise<slackBot.SendSlackBotResponse>;
}

const api1 = (path: string) => `/api/v1${path}` as `/api/v1/${string}`;

export function createSlackBotApi(api: ApiClient): SlackBotApi {
  return {
    list: (eventId) => api.request<slackBot.ListSlackBotsResponse>({ method: "GET", path: api1(slackBot.slackBotsPath(eventId)) }),
    channels: () => api.request<slackBot.ListSlackBotChannelsResponse>({ method: "GET", path: "/api/v1/chat/slack-bots/channels" }),
    create: (eventId, body) =>
      api.request<slackBot.SlackBot, slackBot.CreateSlackBotRequest>({ method: "POST", path: api1(slackBot.slackBotsPath(eventId)), body }),
    update: (eventId, id, body) =>
      api.request<slackBot.SlackBot, slackBot.UpdateSlackBotRequest>({ method: "PUT", path: api1(slackBot.slackBotsPath(eventId, id)), body }),
    remove: (eventId, id) => api.request<void>({ method: "DELETE", path: api1(slackBot.slackBotsPath(eventId, id)) }),
    send: (eventId, id) => api.request<slackBot.SendSlackBotResponse>({ method: "POST", path: api1(`${slackBot.slackBotsPath(eventId, id)}/send`) }),
  };
}

const Ctx = createContext<SlackBotApi | null>(null);

export function SlackBotProvider({ api, children }: { api: ApiClient; children: ReactNode }): JSX.Element {
  const value = useMemo(() => createSlackBotApi(api), [api]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** テスト用: SlackBotApi を直接注入する。 */
export function SlackBotApiProvider({ value, children }: { value: SlackBotApi; children: ReactNode }): JSX.Element {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSlackBotApi(): SlackBotApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useSlackBotApi must be used within <SlackBotProvider>");
  return ctx;
}
