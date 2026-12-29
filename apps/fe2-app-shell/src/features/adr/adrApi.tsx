// イベント ADR の api アダプタと runtime provider。/api/v1/events/:id/adrs → gateway → event-service。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { common, identity, member } from "@dub/types";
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
  /** 承認者の候補（event:admin を持つ active な人で、名簿にログインのひも付きがある人）。 */
  listApprovers(): Promise<AdrApprover[]>;
}

type MembersOverview = member.MembersOverview;
const base = (eventId: string) => `/api/v1/events/${encodeURIComponent(eventId)}/adrs` as `/api/v1/${string}`;

/** cursor ページングを最後まで読む（暴走防止で 10 ページまで）。 */
async function fetchAll<T>(api: ApiClient, path: string, query: Record<string, string> = {}): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const page: common.Paginated<T> = await api.request<common.Paginated<T>>({
      method: "GET",
      path: path as `/api/v1/${string}`,
      query: { ...query, limit: "200", ...(cursor ? { cursor } : {}) },
    });
    out.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

export function createAdrApi(api: ApiClient): AdrApi {
  return {
    list: (eventId, status) =>
      api.request<ListAdrsResponse>({ method: "GET", path: base(eventId), ...(status ? { query: { status } } : {}) }),
    create: (eventId, input) => api.request<AdrItem>({ method: "POST", path: base(eventId), body: input }),
    submit: (eventId, adrId, input) => api.request<AdrItem>({ method: "POST", path: `${base(eventId)}/${encodeURIComponent(adrId)}/submit` as `/api/v1/${string}`, body: input }),
    approve: (eventId, adrId, input) => api.request<AdrItem>({ method: "POST", path: `${base(eventId)}/${encodeURIComponent(adrId)}/approve` as `/api/v1/${string}`, body: input }),
    reject: (eventId, adrId, input) => api.request<AdrItem>({ method: "POST", path: `${base(eventId)}/${encodeURIComponent(adrId)}/return` as `/api/v1/${string}`, body: input }),
    listApprovers: async () => {
      // 確定できるのは event:admin を持つ人だけなので、候補もそこから取る（T-1740）。
      // org 全体のロールで event:admin を持つ active な人 × 名簿でログインのひも付きがある人。
      const [roles, users, overview] = await Promise.all([
        fetchAll<identity.Role>(api, "/api/v1/identity/roles"),
        fetchAll<identity.IdentityUser>(api, "/api/v1/identity/users", { status: "active" }),
        api.request<MembersOverview>({ method: "GET", path: "/api/v1/members/org-overview" }),
      ]);
      const adminRoleIds = new Set(roles.filter((r) => r.permissions.includes("event:admin")).map((r) => r.id));
      const adminUserIds = new Set(users.filter((u) => u.roleIds.some((id) => adminRoleIds.has(id))).map((u) => u.id));
      return overview.members
        .filter((m) => m.identityUserId && adminUserIds.has(m.identityUserId))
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
