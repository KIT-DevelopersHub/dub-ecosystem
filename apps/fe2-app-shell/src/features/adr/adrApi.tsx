// イベント ADR の api アダプタと runtime provider。/api/v1/events/:id/adrs → gateway → event-service。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { member } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";
import type { AdrApprover, AdrItem, AdrStatus, ApproveAdrInput, CreateAdrInput, ListAdrsResponse, ReturnAdrInput, SubmitAdrInput } from "./adrTypes.ts";

export interface AdrApi {
  list(eventId: string, status?: AdrStatus): Promise<ListAdrsResponse>;
  create(eventId: string, input: CreateAdrInput): Promise<AdrItem>;
  submit(eventId: string, adrId: string, input: SubmitAdrInput): Promise<AdrItem>;
  /** 確定（event:admin）。 */
  approve(eventId: string, adrId: string, input: ApproveAdrInput): Promise<AdrItem>;
  /** 差し戻し（event:admin）。理由は必須。 */
  reject(eventId: string, adrId: string, input: ReturnAdrInput): Promise<AdrItem>;
  /** 承認者の候補（名簿で役職 organizer／役割に「統括」を含み、ログインのひも付きがある人）。 */
  listApprovers(): Promise<AdrApprover[]>;
}

type MembersOverview = member.MembersOverview;
const base = (eventId: string) => `/api/v1/events/${encodeURIComponent(eventId)}/adrs` as `/api/v1/${string}`;

export function createAdrApi(api: ApiClient): AdrApi {
  return {
    list: (eventId, status) =>
      api.request<ListAdrsResponse>({ method: "GET", path: base(eventId), ...(status ? { query: { status } } : {}) }),
    create: (eventId, input) => api.request<AdrItem>({ method: "POST", path: base(eventId), body: input }),
    submit: (eventId, adrId, input) => api.request<AdrItem>({ method: "POST", path: `${base(eventId)}/${encodeURIComponent(adrId)}/submit` as `/api/v1/${string}`, body: input }),
    approve: (eventId, adrId, input) => api.request<AdrItem>({ method: "POST", path: `${base(eventId)}/${encodeURIComponent(adrId)}/approve` as `/api/v1/${string}`, body: input }),
    reject: (eventId, adrId, input) => api.request<AdrItem>({ method: "POST", path: `${base(eventId)}/${encodeURIComponent(adrId)}/return` as `/api/v1/${string}`, body: input }),
    listApprovers: async () => {
      const { members } = await api.request<MembersOverview>({ method: "GET", path: "/api/v1/members/org-overview" });
      return members
        .filter((m) => m.identityUserId && (m.position === "organizer" || /統括/.test(m.roleTitle ?? "")))
        .map((m) => ({ id: m.identityUserId as string, name: m.name, ...(m.roleTitle ? { roleLabel: m.roleTitle } : {}) }));
    },
  };
}

const Ctx = createContext<AdrApi | null>(null);

export function AdrProvider({ api, children }: { api: ApiClient; children: ReactNode }): JSX.Element {
  const value = useMemo(() => createAdrApi(api), [api]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** テスト用: AdrApi を直接注入する。 */
export function AdrApiProvider({ value, children }: { value: AdrApi; children: ReactNode }): JSX.Element {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAdrApi(): AdrApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAdrApi must be used within <AdrProvider>");
  return ctx;
}
