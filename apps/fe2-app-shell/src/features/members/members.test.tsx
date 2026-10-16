// Members feature tests: the api adapter maps onto the shell ApiClient.request, and
// MembersPage renders the three views + drives the MembersApi (add/edit/delete
// dialogs, tab switch). All run against a faked MembersApi / ApiClient — no real
// network, green without a live backend.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient, type RequestInput } from "../../lib/api-client.tsx";
import { FakeAuthProvider, editorPermissions, viewerPermissions } from "../../auth/test-support.tsx";
import { createMembersApi, type MembersApi } from "./membersApi.tsx";
import { MembersApiProvider } from "./MembersProvider.tsx";
import { MembersPage } from "./MembersPage.tsx";
import { MemberRosterPage } from "./MemberRosterPage.tsx";
import type { MembersOverview } from "./contracts.ts";

function fakeApiClient(result: unknown = undefined): { api: ApiClient; calls: RequestInput[] } {
  const calls: RequestInput[] = [];
  const request = vi.fn(<TRes,>(input: RequestInput): Promise<TRes> => {
    calls.push(input);
    return Promise.resolve(result as TRes);
  });
  return { api: { request } as unknown as ApiClient, calls };
}

const OVERVIEW: MembersOverview = {
  teams: [
    { id: "t1", key: "venue", name: "会場", color: "#4f46e5", description: null },
    { id: "t2", key: "pr", name: "広報", color: null, description: null },
  ],
  members: [
    { id: "m1", orgId: "o", name: "山田太郎", roleTitle: "会場リーダー", status: "added", teamIds: ["t1"], department: "情報工学科", grade: "3年", identityUserId: null, contact: null, note: null, sortOrder: 1, version: 1, createdAt: "t", updatedAt: "t" },
    { id: "m2", orgId: "o", name: "佐藤花子", roleTitle: null, status: "invited", teamIds: ["t2"], department: null, grade: null, identityUserId: null, contact: null, note: null, sortOrder: 2, version: 1, createdAt: "t", updatedAt: "t" },
  ],
};

function makeApi(overrides: Partial<MembersApi> = {}): MembersApi {
  return {
    getOverview: () => Promise.resolve(OVERVIEW),
    listTeams: () => Promise.resolve({ teams: OVERVIEW.teams }),
    createTeam: vi.fn(),
    updateTeam: vi.fn(),
    deleteTeam: vi.fn(),
    createMember: vi.fn(() => Promise.resolve(OVERVIEW.members[0]!)),
    updateMember: vi.fn(() => Promise.resolve(OVERVIEW.members[0]!)),
    deleteMember: vi.fn(() => Promise.resolve()),
    linkIdentity: vi.fn(() => Promise.resolve(OVERVIEW.members[0]!)),
    listIdentityUsers: vi.fn(() => Promise.resolve({ items: [], nextCursor: null })),
    ...overrides,
  } as MembersApi;
}

// Default subject: 運営メンバー app at 編集 (+ identity:admin) — what member-service now
// demands for a write. Pass `permissions` to render as a 閲覧 subject instead.
function wrap(ui: ReactNode, api: MembersApi, permissions = editorPermissions("members", ["identity:read", "identity:admin"])): JSX.Element {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <FakeAuthProvider permissions={permissions}>
        <ToastProvider>
          <MembersApiProvider value={api}>{ui}</MembersApiProvider>
        </ToastProvider>
      </FakeAuthProvider>
    </QueryClientProvider>
  );
}

describe("createMembersApi", () => {
  it("getOverview GETs /api/v1/members/overview", async () => {
    const { api, calls } = fakeApiClient(OVERVIEW);
    await createMembersApi(api).getOverview();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/members/overview" });
  });

  it("createMember POSTs /api/v1/members/people", async () => {
    const { api, calls } = fakeApiClient(OVERVIEW.members[0]);
    await createMembersApi(api).createMember({ name: "A", status: "added", teamIds: ["t1"] });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/v1/members/people" });
  });

  it("updateMember PATCHes /api/v1/members/people/:id and deleteTeam DELETEs", async () => {
    const { api, calls } = fakeApiClient({ ok: true });
    const m = createMembersApi(api);
    await m.updateMember("m1", { version: 1, status: "invited" });
    await m.deleteTeam("t1");
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/api/v1/members/people/m1" });
    expect(calls[1]).toMatchObject({ method: "DELETE", path: "/api/v1/members/teams/t1" });
  });
});

describe("MembersPage — 3 段階 (policy) の 閲覧 tier", () => {
  // ロール管理で 運営メンバー を「閲覧」にした運営: member-service は書き込みを 403 にするので
  // (requireMembersEdit)、UI も同じ判定で全書き込み操作を無効化し、理由を一行示す。
  it("閲覧のみのとき、追加/編集/削除がすべて押せず理由が表示される", async () => {
    render(wrap(<MembersPage />, makeApi(), viewerPermissions("members", ["identity:read"])));
    expect(await screen.findByTestId("members-teamcard-t1")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("members-readonly-notice")).toBeInTheDocument());
    expect((screen.getByTestId("members-add-member") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("members-add-team") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "山田太郎 を編集" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "山田太郎 を削除" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("編集のときは操作可能で、閲覧バナーも出ない", async () => {
    render(wrap(<MembersPage />, makeApi()));
    expect(await screen.findByTestId("members-teamcard-t1")).toBeInTheDocument();
    await waitFor(() => expect((screen.getByTestId("members-add-member") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId("members-readonly-notice")).not.toBeInTheDocument();
  });
});

// 回帰: 運営名簿(MemberRosterPage) は「メールアドレス(アカウント)と運営メンバーを紐付ける」
// 画面。書き込みは member-service の requireMembersEdit(運営メンバー=編集 AND identity:admin)
// が要るので、UI も同じ条件でしかボタンを出してはいけない(出すと押した瞬間 403 になる)。
describe("運営名簿 (MemberRosterPage) の書き込みゲート", () => {
  it("運営メンバー=閲覧では紐付け/解除/追加/編集/削除を押せず理由が出る", async () => {
    render(wrap(<MemberRosterPage />, makeApi(), viewerPermissions("members", ["identity:read"])));
    await screen.findByTestId("member-roster-page");
    await waitFor(() => expect(screen.getByTestId("members-roster-readonly-notice")).toBeInTheDocument());
    expect((screen.getByTestId("member-roster-add-member") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("members-link-m1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("members-edit-m1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("members-delete-m1") as HTMLButtonElement).disabled).toBe(true);
  });

  it("運営メンバー=編集でも identity:admin が無ければ押せない (サーバと同条件)", async () => {
    render(wrap(<MemberRosterPage />, makeApi(), editorPermissions("members", ["identity:read"])));
    await screen.findByTestId("member-roster-page");
    await waitFor(() => expect((screen.getByTestId("members-link-m1") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("members-roster-readonly-notice")).toBeInTheDocument();
  });

  // 回帰(本命): 他画面で同じメンバーが更新されて version が進んでいると、紐付けが 409
  // MEMBER_VERSION_CONFLICT で落ちていた。最新 version を取り直して1回だけ再試行する。
  it("version が進んでいても紐付けは成功する (409 を自動回復)", async () => {
    let served = 1; // サーバ側の現在 version (裏で 2 に進む)
    const linkIdentity = vi.fn((id: string, req: { identityUserId: string; version: number }) => {
      if (req.version !== served) {
        return Promise.reject(new ApiError(409, { error: { code: "MEMBER_VERSION_CONFLICT", message: `Version conflict for ${id}`, retryable: false } }));
      }
      return Promise.resolve({ ...OVERVIEW.members[0]!, identityUserId: req.identityUserId, version: served + 1 });
    });
    const api = makeApi({
      linkIdentity: linkIdentity as unknown as MembersApi["linkIdentity"],
      listIdentityUsers: () =>
        Promise.resolve({ items: [{ id: "usr_1", orgId: "o", displayName: "山田太郎", email: "yamada@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", createdAt: "t", updatedAt: "t" }], nextCursor: null } as any),
      // 1 回目の取得は version 1、以降は 2 (裏で更新された状態)。
      getOverview: () => {
        const snapshot = { ...OVERVIEW, members: OVERVIEW.members.map((m) => (m.id === "m1" ? { ...m, version: served } : m)) };
        served = 2;
        return Promise.resolve(snapshot);
      },
    });
    render(wrap(<MemberRosterPage />, api));
    await screen.findByTestId("member-roster-page");
    await userEvent.click(await screen.findByTestId("members-link-m1"));
    const dialog = await screen.findByTestId("members-link-dialog");
    await userEvent.click(within(dialog).getByTestId("members-link-option-usr_1"));
    await userEvent.click(within(dialog).getByTestId("members-link-confirm"));
    // 1 回目は古い version で 409、2 回目は最新 version で成功 = 計 2 回呼ばれる。
    await waitFor(() => expect(linkIdentity).toHaveBeenCalledTimes(2));
    expect(linkIdentity.mock.calls[0]![1].version).toBe(1);
    expect(linkIdentity.mock.calls[1]![1].version).toBe(2);
  });

  it("運営メンバー=編集 + identity:admin なら紐付けダイアログが開ける", async () => {
    render(wrap(<MemberRosterPage />, makeApi()));
    await screen.findByTestId("member-roster-page");
    await waitFor(() => expect((screen.getByTestId("members-link-m1") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId("members-roster-readonly-notice")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("members-link-m1"));
    expect(await screen.findByTestId("members-link-dialog")).toBeInTheDocument();
  });
});

describe("MembersPage", () => {
  it("運営メンバー=編集でも identity:admin が無ければ書き込みを出さない (サーバと同条件)", async () => {
    render(wrap(<MembersPage />, makeApi(), editorPermissions("members", ["identity:read"])));
    expect(await screen.findByTestId("members-teamcard-t1")).toBeInTheDocument();
    await waitFor(() => expect((screen.getByTestId("members-add-member") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("members-readonly-notice")).toBeInTheDocument();
  });

  it("opens on チーム別 and has no flat 一覧 tab", async () => {
    render(wrap(<MembersPage />, makeApi()));
    // default view is the team-grouped one, and it lists members under their team.
    expect(await screen.findByTestId("members-teamcard-t1")).toBeInTheDocument();
    expect(screen.getByText("山田太郎")).toBeInTheDocument();
    expect(screen.getByText("佐藤花子")).toBeInTheDocument();
    // the removed 一覧 tab and its flat table must not be present.
    expect(screen.queryByRole("tab", { name: "一覧" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("members-table")).not.toBeInTheDocument();
  });

  it("switches between the team-grouped and org-chart views", async () => {
    render(wrap(<MembersPage />, makeApi()));
    expect(await screen.findByTestId("members-teamcard-t1")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "組織図" }));
    expect(await screen.findByTestId("members-orgchart")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "チーム別" }));
    expect(await screen.findByTestId("members-teamcard-t1")).toBeInTheDocument();
  });

  it("opens the add-member dialog and creates a member", async () => {
    const api = makeApi();
    render(wrap(<MembersPage />, api));
    await screen.findByText("山田太郎");
    await userEvent.click(screen.getByTestId("members-add-member"));
    const dialog = await screen.findByTestId("members-form-dialog");
    await userEvent.type(within(dialog).getByTestId("members-form-name"), "新規 太郎");
    await userEvent.type(within(dialog).getByTestId("members-form-department"), "情報工学科");
    await userEvent.type(within(dialog).getByTestId("members-form-grade"), "2年");
    await userEvent.click(within(dialog).getByTestId("members-form-submit"));
    await waitFor(() => expect(api.createMember).toHaveBeenCalledTimes(1));
    expect((api.createMember as any).mock.calls[0][0]).toMatchObject({ name: "新規 太郎", department: "情報工学科", grade: "2年" });
  });

  it("deletes a member via the confirm dialog", async () => {
    const api = makeApi();
    render(wrap(<MembersPage />, api));
    await screen.findByText("山田太郎");
    // チーム別 view: delete via the member row's アクションアイコン.
    await userEvent.click(screen.getByRole("button", { name: "山田太郎 を削除" }));
    const confirm = await screen.findByTestId("members-confirm-delete");
    await userEvent.click(within(confirm).getByRole("button", { name: "削除" }));
    await waitFor(() => expect(api.deleteMember).toHaveBeenCalledWith("m1"));
  });

  // Regression: the 組織図 must reflect the SAME population as the 一覧 (辞退除く). Nobody
  // should silently vanish — not team-less members, not members whose teamIds point at a
  // team that no longer exists (orphan ref). Declined stays hidden by design.
  it("組織図 shows every non-declined member (team-less + orphan-team refs included)", async () => {
    const overview: MembersOverview = {
      teams: [{ id: "t1", key: "venue", name: "会場", color: "#16a34a", description: null }],
      members: [
        { id: "p_team", orgId: "o", name: "所属アリ子", roleTitle: "会場リーダー", status: "added", teamIds: ["t1"], department: null, grade: null, identityUserId: null, contact: null, note: null, sortOrder: 1, version: 1, createdAt: "t", updatedAt: "t" },
        { id: "p_none", orgId: "o", name: "未所属無太郎", roleTitle: null, status: "added", teamIds: [], department: null, grade: null, identityUserId: null, contact: null, note: null, sortOrder: 2, version: 1, createdAt: "t", updatedAt: "t" },
        { id: "p_orphan", orgId: "o", name: "幽霊参照子", roleTitle: null, status: "added", teamIds: ["deleted_team_999"], department: null, grade: null, identityUserId: null, contact: null, note: null, sortOrder: 3, version: 1, createdAt: "t", updatedAt: "t" },
        { id: "p_gone", orgId: "o", name: "辞退済子", roleTitle: null, status: "declined", teamIds: ["t1"], department: null, grade: null, identityUserId: null, contact: null, note: null, sortOrder: 4, version: 1, createdAt: "t", updatedAt: "t" },
      ],
    };
    render(wrap(<MembersPage />, makeApi({ getOverview: () => Promise.resolve(overview) })));
    await screen.findByText("所属アリ子");
    await userEvent.click(screen.getByRole("tab", { name: "組織図" }));
    await screen.findByTestId("members-orgchart");
    // 3 non-declined members are ALL rendered as org chips; the declined one is not.
    expect(screen.getByTestId("members-orgchip-p_team")).toBeInTheDocument();
    expect(screen.getByTestId("members-orgchip-p_none")).toBeInTheDocument();
    expect(screen.getByTestId("members-orgchip-p_orphan")).toBeInTheDocument();
    expect(screen.queryByTestId("members-orgchip-p_gone")).not.toBeInTheDocument();
    // team-less + orphan-ref members land in the muted 未所属 note (NOT a pseudo-team
    // column) at the foot of the chart.
    const org = screen.getByTestId("members-orgchart");
    const note = within(org).getByTestId("members-orgchart-unassigned");
    expect(note).toBeInTheDocument();
    expect(within(note).getByText("未所属（チーム未割り当て）")).toBeInTheDocument();
    expect(within(note).getByTestId("members-orgchip-p_none")).toBeInTheDocument();
    expect(within(note).getByTestId("members-orgchip-p_orphan")).toBeInTheDocument();
  });
});
