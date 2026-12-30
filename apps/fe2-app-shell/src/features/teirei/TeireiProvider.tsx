// 定例 Meeting の api アダプタと runtime provider。読み書きは /api/v1/meetings/teirei (パスは @dub/types teirei が SoT)
// → gateway (segment meetings) → drive-share-service。カレンダーの定例と Drive の議事録・資料の対応だけを扱う。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { meeting, teirei } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";

export interface TeireiApi {
  list(): Promise<teirei.ListTeireiResponse>;
  createDoc(meetingId: string, date: string, kind: teirei.DocKind, body: teirei.CreateDocRequest): Promise<teirei.CreateDocResponse>;
  linkDoc(meetingId: string, date: string, kind: teirei.DocKind, body: teirei.LinkDocRequest): Promise<teirei.MeetingDoc>;
  unlinkDoc(meetingId: string, date: string, kind: teirei.DocKind): Promise<void>;
  saveSettings(meetingId: string, body: teirei.UpdateSettingsRequest): Promise<teirei.TeireiSettings>;
  getAgenda(meetingId: string, date: string): Promise<teirei.AgendaResponse>;
  saveAgenda(meetingId: string, date: string, body: teirei.UpdateAgendaRequest): Promise<teirei.AgendaResponse>;
  /** カレンダー側の議事録 (Meet の文字起こし・Gemini のメモ)。招待された人・作った人・ミーティング編集の権限者だけが読める。 */
  listCalendarMinutes(meetingId: string): Promise<meeting.ListMeetingMinutesResponse>;
}

const api1 = (path: string) => `/api/v1${path}` as `/api/v1/${string}`;

export function createTeireiApi(api: ApiClient): TeireiApi {
  return {
    list: () => api.request<teirei.ListTeireiResponse>({ method: "GET", path: api1(teirei.teireiPath()) }),
    createDoc: (m, d, k, body) =>
      api.request<teirei.CreateDocResponse, teirei.CreateDocRequest>({ method: "POST", path: api1(teirei.docPath(m, d, k)), body }),
    linkDoc: (m, d, k, body) => api.request<teirei.MeetingDoc, teirei.LinkDocRequest>({ method: "PUT", path: api1(teirei.docPath(m, d, k)), body }),
    unlinkDoc: (m, d, k) => api.request<void>({ method: "DELETE", path: api1(teirei.docPath(m, d, k)) }),
    saveSettings: (m, body) =>
      api.request<teirei.TeireiSettings, teirei.UpdateSettingsRequest>({ method: "PUT", path: api1(teirei.settingsPath(m)), body }),
    getAgenda: (m, d) => api.request<teirei.AgendaResponse>({ method: "GET", path: api1(teirei.agendaPath(m, d)) }),
    saveAgenda: (m, d, body) =>
      api.request<teirei.AgendaResponse, teirei.UpdateAgendaRequest>({ method: "PUT", path: api1(teirei.agendaPath(m, d)), body }),
    listCalendarMinutes: (m) => api.request<meeting.ListMeetingMinutesResponse>({ method: "GET", path: api1(`/meetings/${encodeURIComponent(m)}/minutes`) }),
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
