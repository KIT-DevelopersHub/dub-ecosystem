// 定例 Meeting の api アダプタと runtime provider。イベントの中のアプリなので、読み書きは
// /api/v1/events/:eventId/teirei (パスは @dub/types teirei.meetingsPath / sessionsPath が SoT) → gateway → event-service。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { teirei } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";

export interface TeireiApi {
  list(eventId: string): Promise<teirei.ListMeetingsResponse>;
  create(eventId: string, body: teirei.CreateMeetingRequest): Promise<teirei.CreateMeetingResponse>;
  update(eventId: string, id: string, body: teirei.UpdateMeetingRequest): Promise<teirei.Meeting>;
  remove(eventId: string, id: string): Promise<void>;
  sessions(eventId: string, meetingId: string): Promise<teirei.ListSessionsResponse>;
  createNext(eventId: string, meetingId: string, body: teirei.CreateNextSessionRequest): Promise<teirei.MeetingSession>;
  updateSession(eventId: string, meetingId: string, id: string, body: teirei.UpdateSessionRequest): Promise<teirei.MeetingSession>;
  removeSession(eventId: string, meetingId: string, id: string): Promise<void>;
}

const api1 = (path: string) => `/api/v1${path}` as `/api/v1/${string}`;

export function createTeireiApi(api: ApiClient): TeireiApi {
  return {
    list: (eventId) => api.request<teirei.ListMeetingsResponse>({ method: "GET", path: api1(teirei.meetingsPath(eventId)) }),
    create: (eventId, body) =>
      api.request<teirei.CreateMeetingResponse, teirei.CreateMeetingRequest>({ method: "POST", path: api1(teirei.meetingsPath(eventId)), body }),
    update: (eventId, id, body) =>
      api.request<teirei.Meeting, teirei.UpdateMeetingRequest>({ method: "PUT", path: api1(teirei.meetingsPath(eventId, id)), body }),
    remove: (eventId, id) => api.request<void>({ method: "DELETE", path: api1(teirei.meetingsPath(eventId, id)) }),
    sessions: (eventId, meetingId) => api.request<teirei.ListSessionsResponse>({ method: "GET", path: api1(teirei.sessionsPath(eventId, meetingId)) }),
    createNext: (eventId, meetingId, body) =>
      api.request<teirei.MeetingSession, teirei.CreateNextSessionRequest>({ method: "POST", path: api1(teirei.sessionsPath(eventId, meetingId)), body }),
    updateSession: (eventId, meetingId, id, body) =>
      api.request<teirei.MeetingSession, teirei.UpdateSessionRequest>({ method: "PUT", path: api1(teirei.sessionsPath(eventId, meetingId, id)), body }),
    removeSession: (eventId, meetingId, id) => api.request<void>({ method: "DELETE", path: api1(teirei.sessionsPath(eventId, meetingId, id)) }),
  };
}

const Ctx = createContext<TeireiApi | null>(null);

export function TeireiProvider({ api, children }: { api: ApiClient; children: ReactNode }): JSX.Element {
  const value = useMemo(() => createTeireiApi(api), [api]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** テスト用: TeireiApi を直接注入する。 */
export function TeireiApiProvider({ value, children }: { value: TeireiApi; children: ReactNode }): JSX.Element {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTeireiApi(): TeireiApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useTeireiApi must be used within <TeireiProvider>");
  return ctx;
}
