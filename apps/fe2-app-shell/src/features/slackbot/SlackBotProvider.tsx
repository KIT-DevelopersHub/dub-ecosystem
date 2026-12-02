// Slack bot の api アダプタと runtime provider。/api/v1/chat/slack-bots → gateway → chat-service。
// 契約型は @dub/types `slackBot`。イベントの候補は既存の /api/v1/events を読む。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { event, slackBot } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";

export interface SlackBotApi {
  list(): Promise<slackBot.ListSlackBotsResponse>;
  channels(): Promise<slackBot.ListSlackBotChannelsResponse>;
  events(): Promise<event.ListEventsResponse>;
  create(body: slackBot.CreateSlackBotRequest): Promise<slackBot.SlackBot>;
  update(id: string, body: slackBot.UpdateSlackBotRequest): Promise<slackBot.SlackBot>;
  remove(id: string): Promise<void>;
  send(id: string): Promise<slackBot.SendSlackBotResponse>;
}

const BASE = "/api/v1/chat/slack-bots" as const;
const one = (id: string) => `/api/v1/chat/slack-bots/${encodeURIComponent(id)}` as const;

export function createSlackBotApi(api: ApiClient): SlackBotApi {
  return {
    list: () => api.request<slackBot.ListSlackBotsResponse>({ method: "GET", path: BASE }),
    channels: () => api.request<slackBot.ListSlackBotChannelsResponse>({ method: "GET", path: `${BASE}/channels` }),
    events: () => api.request<event.ListEventsResponse>({ method: "GET", path: "/api/v1/events", query: { limit: 100 } }),
    create: (body) => api.request<slackBot.SlackBot, slackBot.CreateSlackBotRequest>({ method: "POST", path: BASE, body }),
    update: (id, body) => api.request<slackBot.SlackBot, slackBot.UpdateSlackBotRequest>({ method: "PUT", path: one(id), body }),
    remove: (id) => api.request<void>({ method: "DELETE", path: one(id) }),
    send: (id) => api.request<slackBot.SendSlackBotResponse>({ method: "POST", path: `${one(id)}/send` }),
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
