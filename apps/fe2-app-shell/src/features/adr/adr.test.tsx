// イベント ADR 一覧のテスト：表示・状態の絞り込み・空・エラー。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { AdrApiProvider, createAdrApi } from "./adrApi.tsx";
import { ApiError, type ApiClient } from "../../lib/api-client.tsx";
import type { AdrApi } from "./adrApi.tsx";
import { AdrListScreen } from "./AdrListScreen.tsx";
import { AdrDecidedPanel } from "./AdrDecidedPanel.tsx";
import { adrLabel, type AdrItem } from "./adrTypes.ts";

const adr = (over: Partial<AdrItem> = {}): AdrItem => ({
  id: "adr_1", eventId: "evt_1", seq: 1, originalNo: null, title: "会場を A 館にする", status: "draft",
  decision: "A 館で行う", reason: "広さ", authorId: "usr_1", approverId: null, supersedesId: null,
  submittedAt: null, decidedAt: null, version: 1, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z", ...over,
});

const noCall = async (): Promise<AdrItem> => { throw new Error("unused"); };

function mount(partial: Pick<AdrApi, "list"> & Partial<AdrApi>, canCreate = false, viewer?: { id: string; isIdentityAdmin: boolean }) {
  const api: AdrApi = { create: noCall, submit: noCall, approve: noCall, reject: noCall, listApprovers: async () => [], ...partial };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdrApiProvider value={api}><AdrListScreen eventId="evt_1" canCreate={canCreate} viewer={viewer} /></AdrApiProvider>
    </QueryClientProvider>,
  );
}

describe("adrLabel", () => {
  it("元の番号を優先し、無ければ連番から作る", () => {
    expect(adrLabel({ seq: 3, originalNo: "ADR-3001" })).toBe("ADR-3001");
    expect(adrLabel({ seq: 3, originalNo: null })).toBe("ADR-003");
  });
});

describe("AdrListScreen", () => {
  it("一覧を表示する", async () => {
    const list = vi.fn(async () => ({ items: [adr(), adr({ id: "adr_2", seq: 2, title: "懇親会を開く", status: "decided", decidedAt: "2026-12-10T00:00:00Z" })] }));
    mount({ list });
    expect(await screen.findByTestId("fe2-adr-row-adr_1")).toHaveTextContent("会場を A 館にする");
    expect(screen.getByTestId("fe2-adr-row-adr_2")).toHaveTextContent("確定");
    expect(list).toHaveBeenCalledWith("evt_1", undefined);
  });

  it("状態で絞ると status を付けて取り直す", async () => {
    const list = vi.fn(async () => ({ items: [adr()] }));
    mount({ list });
    await screen.findByTestId("fe2-adr-list");
    fireEvent.click(screen.getByRole("tab", { name: "提出済み" }));
    await waitFor(() => expect(list).toHaveBeenCalledWith("evt_1", "submitted"));
  });

  it("0 件なら空の表示", async () => {
    mount({ list: async () => ({ items: [] }) });
    expect(await screen.findByText("決定記録がありません")).toBeInTheDocument();
  });

  it("失敗したらエラーと再読み込み", async () => {
    mount({ list: async () => { throw new Error("x"); } });
    expect(await screen.findByTestId("fe2-adr-error")).toBeInTheDocument();
  });
});

describe("AdrListScreen 作成", () => {
  it("event:write が無ければ作成ボタンを出さない", async () => {
    mount({ list: async () => ({ items: [] }) });
    await screen.findByText("決定記録がありません");
    expect(screen.queryByTestId("fe2-adr-create-open")).toBeNull();
  });

  it("題名が空のうちは作れない", async () => {
    mount({ list: async () => ({ items: [] }) }, true);
    fireEvent.click(await screen.findByTestId("fe2-adr-create-open"));
    expect(await screen.findByTestId("fe2-adr-create-submit")).toBeDisabled();
  });

  it("題名を入れて作ると create を呼び、閉じて一覧を取り直す", async () => {
    const list = vi.fn(async () => ({ items: [] as AdrItem[] }));
    const create = vi.fn(async () => adr({ id: "adr_9", title: "懇親会を開く" }));
    mount({ list, create }, true);
    fireEvent.click(await screen.findByTestId("fe2-adr-create-open"));
    fireEvent.change(await screen.findByTestId("fe2-adr-create-title"), { target: { value: " 懇親会を開く " } });
    fireEvent.change(screen.getByTestId("fe2-adr-create-reason"), { target: { value: "交流のため" } });
    fireEvent.click(screen.getByTestId("fe2-adr-create-submit"));
    await waitFor(() => expect(create).toHaveBeenCalledWith("evt_1", { title: "懇親会を開く", reason: "交流のため" }));
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.queryByTestId("fe2-adr-create-drawer")).toBeNull());
  });

  it("作成に失敗したら入力を残してエラーを出す", async () => {
    const create = vi.fn(async () => { throw new Error("boom"); });
    mount({ list: async () => ({ items: [] }), create }, true);
    fireEvent.click(await screen.findByTestId("fe2-adr-create-open"));
    fireEvent.change(await screen.findByTestId("fe2-adr-create-title"), { target: { value: "A" } });
    fireEvent.click(screen.getByTestId("fe2-adr-create-submit"));
    expect(await screen.findByTestId("fe2-adr-create-error")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-adr-create-title")).toHaveValue("A");
  });
});

describe("AdrListScreen 提出ダイアログ", () => {
  const draftList = async () => ({ items: [adr()] });

  it("承認者の候補を読めない（403）ときは「権限なし」と出す", async () => {
    const listApprovers = vi.fn(async () => { throw new ApiError(403, { error: { code: "FORBIDDEN", message: "forbidden" } } as never); });
    mount({ list: draftList, listApprovers }, true, { id: "usr_1", isIdentityAdmin: false });
    fireEvent.click(await screen.findByTestId("fe2-adr-submit-open-adr_1"));
    expect(await screen.findByTestId("fe2-adr-submit-approvers-error")).toHaveTextContent("承認者の候補を読めません（権限なし）");
    expect(screen.queryByTestId("fe2-adr-submit-no-approver")).toBeNull();
  });

  it("403 以外の失敗は「読み込めませんでした」と出す", { timeout: 15000 }, async () => {
    mount({ list: draftList, listApprovers: async () => { throw new Error("boom"); } }, true, { id: "usr_1", isIdentityAdmin: false });
    fireEvent.click(await screen.findByTestId("fe2-adr-submit-open-adr_1"));
    // フック側の再試行（最大2回）が終わってから出る。
    expect(await screen.findByTestId("fe2-adr-submit-approvers-error", undefined, { timeout: 8000 })).toHaveTextContent("読み込めませんでした");
  });
});

describe("listApprovers", () => {
  const members = [
    { id: "m1", name: "山田", position: "member", roleTitle: null, identityUserId: "usr_1" },
    { id: "m2", name: "佐藤", position: "member", roleTitle: "統括リーダー", identityUserId: "usr_2" },
    { id: "m3", name: "鈴木", position: "organizer", roleTitle: null, identityUserId: null },
    { id: "m4", name: "高橋", position: "organizer", roleTitle: "会場", identityUserId: "usr_4" },
    { id: "m5", name: "田中", position: "member", roleTitle: null, identityUserId: "usr_5" },
  ];
  const roles = [
    { id: "role_admin", name: "admin", permissions: ["event:admin", "event:write"] },
    { id: "role_member", name: "member", permissions: ["event:read"] },
  ];
  const users = [
    { id: "usr_1", roleIds: ["role_admin"], status: "active" },
    { id: "usr_2", roleIds: ["role_member", "role_admin"], status: "active" },
    { id: "usr_3", roleIds: ["role_admin"], status: "active" }, // 名簿にひも付きなし
    { id: "usr_4", roleIds: ["role_member"], status: "active" }, // organizer でも event:admin なし
    { id: "usr_5", roleIds: ["role_member"], status: "active" },
  ];

  it("event:admin を持ち、ログインのひも付きがある人だけ返す（役職・役割名は見ない）", async () => {
    const request = vi.fn(async ({ path }: { path: string }) => {
      if (path === "/api/v1/identity/roles") return { items: roles, nextCursor: null };
      if (path === "/api/v1/identity/users") return { items: users, nextCursor: null };
      return { teams: [], members };
    });
    const api = createAdrApi({ request } as unknown as ApiClient);
    expect(await api.listApprovers()).toEqual([
      { id: "usr_1", name: "山田" },
      { id: "usr_2", name: "佐藤", roleLabel: "統括リーダー" },
    ]);
  });

  it("ユーザー一覧が次のページに続くときは最後まで読む", async () => {
    const request = vi.fn(async ({ path, query }: { path: string; query?: Record<string, string> }) => {
      if (path === "/api/v1/identity/roles") return { items: roles, nextCursor: null };
      if (path === "/api/v1/identity/users") {
        return query?.cursor ? { items: [users[1]], nextCursor: null } : { items: [users[3]], nextCursor: "c2" };
      }
      return { teams: [], members };
    });
    const api = createAdrApi({ request } as unknown as ApiClient);
    expect(await api.listApprovers()).toEqual([{ id: "usr_2", name: "佐藤", roleLabel: "統括リーダー" }]);
  });
});

describe("AdrDecidedPanel", () => {
  const mountPanel = (list: AdrApi["list"], onOpenAll = vi.fn()) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const api: AdrApi = { list, create: noCall, submit: noCall, approve: noCall, reject: noCall, listApprovers: async () => [] };
    render(<QueryClientProvider client={qc}><AdrApiProvider value={api}><AdrDecidedPanel eventId="evt_1" onOpenAll={onOpenAll} /></AdrApiProvider></QueryClientProvider>);
    return onOpenAll;
  };

  it("確定だけを取り、新しい順に最大 5 件出す", async () => {
    const items = Array.from({ length: 7 }, (_, i) => adr({ id: `adr_${i}`, seq: i + 1, title: `決定${i}`, status: "decided", decidedAt: `2026-12-0${i + 1}T00:00:00Z` }));
    const list = vi.fn(async () => ({ items }));
    mountPanel(list);
    expect(await screen.findByTestId("fe2-adr-decided-adr_6")).toHaveTextContent("決定6");
    expect(screen.queryByTestId("fe2-adr-decided-adr_1")).toBeNull();
    expect(screen.getAllByTestId(/^fe2-adr-decided-adr_/)).toHaveLength(5);
    expect(list).toHaveBeenCalledWith("evt_1", "decided");
  });

  it("0 件なら空の文言と、全件への導線", async () => {
    const onOpenAll = mountPanel(async () => ({ items: [] }));
    expect(await screen.findByTestId("fe2-adr-decided-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("fe2-adr-decided-open-all"));
    expect(onOpenAll).toHaveBeenCalled();
  });

  it("読み込めなかったら何も出さない", async () => {
    mountPanel(async () => { throw new Error("x"); });
    await waitFor(() => expect(screen.queryByTestId("fe2-adr-decided")).toBeNull());
  });
});
