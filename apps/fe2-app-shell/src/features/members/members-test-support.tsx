// Shared fixtures/harness for the 運営メンバー feature tests (members.test.tsx,
// rosterExport.test.tsx). Kept in one place so a contract change (e.g. a new Member
// field) is fixed once instead of in every test file.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import type { ReactNode } from "react";
import { vi } from "vitest";
import type { ApiClient, RequestInput } from "../../lib/api-client.tsx";
import { FakeAuthProvider, editorPermissions } from "../../auth/test-support.tsx";
import type { MembersApi } from "./membersApi.tsx";
import { MembersApiProvider } from "./MembersProvider.tsx";
import type { MembersOverview } from "./contracts.ts";

export function fakeApiClient(result: unknown = undefined): { api: ApiClient; calls: RequestInput[] } {
  const calls: RequestInput[] = [];
  const request = vi.fn(<TRes,>(input: RequestInput): Promise<TRes> => {
    calls.push(input);
    return Promise.resolve(result as TRes);
  });
  return { api: { request } as unknown as ApiClient, calls };
}

export const OVERVIEW: MembersOverview = {
  teams: [
    { id: "t1", key: "venue", name: "会場", color: "#4f46e5", description: null },
    { id: "t2", key: "pr", name: "広報", color: null, description: null },
  ],
  members: [
    { id: "m1", orgId: "o", name: "山田太郎", roleTitle: "会場リーダー", status: "added", teamIds: ["t1"], department: "情報工学科", grade: "3年", identityUserId: null, contact: null, note: null, sortOrder: 1, version: 1, createdAt: "t", updatedAt: "t" },
    { id: "m2", orgId: "o", name: "佐藤花子", roleTitle: null, status: "invited", teamIds: ["t2"], department: null, grade: null, identityUserId: null, contact: null, note: null, sortOrder: 2, version: 1, createdAt: "t", updatedAt: "t" },
  ],
};

export function makeApi(overrides: Partial<MembersApi> = {}): MembersApi {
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
export function wrap(
  ui: ReactNode,
  api: MembersApi,
  permissions = editorPermissions("members", ["identity:read", "identity:admin"]),
): JSX.Element {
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
