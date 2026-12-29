// DriveShare feature tests: the api adapter maps onto the shell ApiClient.request,
// the pure helpers are correct, and the manager screen drives the DriveShareApi
// (list → select → permissions, grant validation, role change, revoke confirm, link
// toggle). All run against a faked DriveShareApi / ApiClient — no real network, green
// without a live backend.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { identity } from "@dub/types";
import { FakeAuthProvider, editorPermissions, viewerPermissions } from "../../auth/test-support.tsx";
import type { ApiClient, RequestInput } from "../../lib/api-client.tsx";
import {
  createDriveShareApi,
  driftDetail,
  driftGranteeLabel,
  driveRoleLabel,
  finishRoleGrant,
  isValidEmail,
  roleGrantChipLabel,
  roleLabel,
  type DriveShareApi,
  type FileShareDrift,
  type ListFilesResult,
  type ListPermissionsResult,
  type ListRoleGrantsResult,
  type ListRolesResult,
  type RoleFileGrant,
  type SharePermission,
} from "./driveShareApi.tsx";
import { DriveShareApiProvider } from "./DriveShareProvider.tsx";
import { DriveShareScreen } from "./DriveShareScreen.tsx";

function fakeApi(result: unknown = undefined): { api: ApiClient; calls: RequestInput[] } {
  const calls: RequestInput[] = [];
  const request = vi.fn(<TRes,>(input: RequestInput): Promise<TRes> => {
    calls.push(input);
    return Promise.resolve(result as TRes);
  });
  return { api: { request } as unknown as ApiClient, calls };
}

/** Drive共有 編集 + the keys the Google account setting needs (= the server's POLICY_TABLE). */
const ADMIN: identity.PermissionKey[] = editorPermissions("driveshare", ["drive:read", "drive:write", "drive:settings_view", "drive:settings_edit"]);

function wrap(ui: ReactNode, api: DriveShareApi, permissions: readonly identity.PermissionKey[] = ADMIN): JSX.Element {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <FakeAuthProvider permissions={permissions}>
        <ToastProvider>
          <DriveShareApiProvider value={api}>{ui}</DriveShareApiProvider>
        </ToastProvider>
      </FakeAuthProvider>
    </QueryClientProvider>
  );
}

const OWNER: SharePermission = { id: "p_owner", type: "user", role: "owner", emailAddress: "hackit@gmail.com", displayName: "Hackit 運営", domain: null, inherited: false };
const READER: SharePermission = { id: "p_reader", type: "user", role: "reader", emailAddress: "sponsor@example.com", displayName: "協賛担当", domain: null, inherited: false };
const INHERITED: SharePermission = { id: "p_inh", type: "user", role: "writer", emailAddress: "staff-a@example.com", displayName: "スタッフA", domain: null, inherited: true };

const FILES: ListFilesResult = {
  files: [
    { id: "fld_root", name: "Hackit 2026 共有", mimeType: "application/vnd.google-apps.folder", isFolder: true, ownerName: "Hackit 運営", modifiedTime: "2026-08-10T09:00:00Z", webViewLink: null, linkShared: false },
    { id: "fil_budget", name: "予算管理.xlsx", mimeType: "application/vnd.google-apps.spreadsheet", isFolder: false, ownerName: "Hackit 運営", modifiedTime: "2026-08-11T23:10:00Z", webViewLink: null, linkShared: false },
  ],
  nextCursor: null,
};
const PERMS: ListPermissionsResult = { fileId: "fil_budget", permissions: [OWNER, READER] };

const ROLES: ListRolesResult = {
  items: [
    { id: "role_dev", orgId: "org_1", name: "開発", permissions: ["drive:read"], isSystem: false },
    { id: "role_venue", orgId: "org_1", name: "会場", permissions: ["drive:read"], isSystem: false },
  ],
  nextCursor: null,
};
const DEV_GRANT: RoleFileGrant = {
  id: "rg_dev", fileId: "fil_budget", roleId: "role_dev", roleName: "開発", driveRole: "writer",
  memberCount: 5, appliedCount: 5, grantedBy: "hackit@gmail.com", grantedAt: "2026-08-12T00:00:00Z",
};
const ROLE_GRANTS: ListRoleGrantsResult = { items: [DEV_GRANT] };
const NO_DRIFT: FileShareDrift = { fileId: "fil_budget", grantCount: 1, expectedCount: 5, matchedCount: 5, items: [] };
const DRIFT: FileShareDrift = {
  fileId: "fil_budget",
  grantCount: 1,
  expectedCount: 5,
  matchedCount: 3,
  items: [
    { kind: "unexpected", permissionId: "p_reader", granteeType: "user", email: "sponsor@example.com", displayName: "協賛担当", domain: null, actualRole: "reader", expectedRole: null, roleNames: [] },
    { kind: "unexpected", permissionId: "p_anyone", granteeType: "anyone", email: null, displayName: null, domain: null, actualRole: "reader", expectedRole: null, roleNames: [] },
    { kind: "insufficient_role", permissionId: "p_dev4", granteeType: "user", email: "dev4@example.com", displayName: null, domain: null, actualRole: "reader", expectedRole: "writer", roleNames: ["開発"] },
    { kind: "missing", permissionId: null, granteeType: "user", email: "dev5@example.com", displayName: null, domain: null, actualRole: null, expectedRole: "writer", roleNames: ["開発"] },
  ],
};

function stubApi(over: Partial<DriveShareApi> = {}): DriveShareApi {
  return {
    listFiles: () => Promise.resolve(FILES),
    listPermissions: () => Promise.resolve(PERMS),
    grant: (_f, req) => Promise.resolve({ permission: { id: "p_new", type: "user", role: req.role, emailAddress: req.emailAddress, displayName: null, domain: null, inherited: false } }),
    updateRole: (_f, id, role) => Promise.resolve({ permission: { ...READER, id, role } }),
    revoke: () => Promise.resolve({ revoked: true }),
    setLinkSharing: (_f, req) => Promise.resolve({ fileId: "fil_budget", permissions: req.enabled ? [OWNER, READER, { id: "p_anyone", type: "anyone", role: "reader", emailAddress: null, displayName: null, domain: null, inherited: false }] : [OWNER, READER] }),
    listRoles: () => Promise.resolve(ROLES),
    listAllRoleGrants: () => Promise.resolve(ROLE_GRANTS),
    listRoleGrants: () => Promise.resolve(ROLE_GRANTS),
    grantRole: (fileId, req) => Promise.resolve({ id: "rg_new", fileId, roleId: req.roleId, roleName: "会場", driveRole: req.driveRole, memberCount: 3, appliedCount: 3, grantedBy: "hackit@gmail.com", grantedAt: "2026-08-13T00:00:00Z" }),
    revokeRoleGrant: () => Promise.resolve(),
    reapplyRoleGrant: (fileId, roleId) => Promise.resolve({ ...DEV_GRANT, fileId, roleId }),
    getShareDrift: () => Promise.resolve(NO_DRIFT),
    getGoogleAccounts: () => Promise.resolve({ accounts: [], canConnect: false }),
    startGoogleConnect: () => Promise.resolve({ authUrl: "https://accounts.google.com/" }),
    completeGoogleConnect: () => Promise.resolve({ accounts: [], canConnect: false }),
    switchGoogleAccount: () => Promise.resolve({ accounts: [], canConnect: false }),
    removeGoogleAccount: () => Promise.resolve(),
    ...over,
  };
}

describe("createDriveShareApi", () => {
  it("listFiles GETs /api/v1/driveshare/files and forwards q/limit", async () => {
    const { api, calls } = fakeApi({ files: [], nextCursor: null });
    await createDriveShareApi(api).listFiles({ q: "予算", limit: 50 });
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/driveshare/files", query: { q: "予算", limit: 50 } });
  });

  it("listFiles omits the query object entirely when no params are given", async () => {
    const { api, calls } = fakeApi({ files: [], nextCursor: null });
    await createDriveShareApi(api).listFiles();
    expect(calls[0]!.query).toBeUndefined();
  });

  it("listPermissions GETs the file's permissions", async () => {
    const { api, calls } = fakeApi(PERMS);
    await createDriveShareApi(api).listPermissions("fld_root");
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/driveshare/files/fld_root/permissions" });
  });

  it("grant POSTs the email + role", async () => {
    const { api, calls } = fakeApi({ permission: READER });
    await createDriveShareApi(api).grant("fil_budget", { emailAddress: "x@example.com", role: "writer" });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/v1/driveshare/files/fil_budget/permissions", body: { emailAddress: "x@example.com", role: "writer" } });
  });

  it("updateRole PATCHes the permission and revoke DELETEs it", async () => {
    const { api, calls } = fakeApi({ permission: READER });
    const d = createDriveShareApi(api);
    await d.updateRole("fil_budget", "p_reader", "commenter");
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/api/v1/driveshare/files/fil_budget/permissions/p_reader", body: { role: "commenter" } });
    await d.revoke("fil_budget", "p_reader");
    expect(calls[1]).toMatchObject({ method: "DELETE", path: "/api/v1/driveshare/files/fil_budget/permissions/p_reader" });
  });

  it("setLinkSharing PUTs the toggle", async () => {
    const { api, calls } = fakeApi(PERMS);
    await createDriveShareApi(api).setLinkSharing("fil_budget", { enabled: true, role: "reader" });
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/api/v1/driveshare/files/fil_budget/link", body: { enabled: true, role: "reader" } });
  });

  it("listRoles GETs identity roles via the gateway", async () => {
    const { api, calls } = fakeApi(ROLES);
    await createDriveShareApi(api).listRoles();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/identity/roles" });
  });

  it("listAllRoleGrants + listRoleGrants GET the right paths", async () => {
    const { api, calls } = fakeApi(ROLE_GRANTS);
    const d = createDriveShareApi(api);
    await d.listAllRoleGrants();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/driveshare/role-grants" });
    await d.listRoleGrants("fil_budget");
    expect(calls[1]).toMatchObject({ method: "GET", path: "/api/v1/driveshare/files/fil_budget/role-grants" });
  });

  it("grantRole POSTs roleId + driveRole; reapply/revoke hit the sub-paths", async () => {
    const { api, calls } = fakeApi(DEV_GRANT);
    const d = createDriveShareApi(api);
    await d.grantRole("fil_budget", { roleId: "role_dev", driveRole: "writer" });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/v1/driveshare/files/fil_budget/role-grants", body: { roleId: "role_dev", driveRole: "writer" } });
    await d.reapplyRoleGrant("fil_budget", "role_dev");
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/v1/driveshare/files/fil_budget/role-grants/role_dev/reapply" });
    await d.revokeRoleGrant("fil_budget", "role_dev");
    expect(calls[2]).toMatchObject({ method: "DELETE", path: "/api/v1/driveshare/files/fil_budget/role-grants/role_dev" });
  });

  it("getShareDrift GETs the file's drift", async () => {
    const { api, calls } = fakeApi(NO_DRIFT);
    await createDriveShareApi(api).getShareDrift("fil_budget");
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/driveshare/files/fil_budget/drift" });
  });
});

describe("helpers", () => {
  it("isValidEmail", () => {
    expect(isValidEmail("a@b.com")).toBe(true);
    expect(isValidEmail(" a@b.com ")).toBe(true);
    expect(isValidEmail("nope")).toBe(false);
  });
  it("roleLabel", () => {
    expect(roleLabel("owner")).toBe("オーナー");
    expect(roleLabel("writer")).toBe("編集者");
    expect(roleLabel("reader")).toBe("閲覧者");
  });
  it("driveRoleLabel maps reader/commenter/writer to short labels", () => {
    expect(driveRoleLabel("reader")).toBe("閲覧");
    expect(driveRoleLabel("commenter")).toBe("コメント");
    expect(driveRoleLabel("writer")).toBe("編集");
  });
  it("roleGrantChipLabel formats as `<roleName>: <driveRole>`", () => {
    expect(roleGrantChipLabel({ roleName: "開発", driveRole: "writer" })).toBe("開発: 編集");
    expect(roleGrantChipLabel({ roleName: "会場", driveRole: "reader" })).toBe("会場: 閲覧");
  });
  it("drift labels name the grantee and say what the roles call for", () => {
    expect(driftGranteeLabel(DRIFT.items[1]!)).toBe("リンクを知っている全員");
    expect(driftGranteeLabel({ granteeType: "domain", email: null, displayName: null, domain: "example.com" })).toBe("example.com ドメインの全員");
    expect(driftDetail(DRIFT.items[0]!)).toBe("閲覧者（どのロールにも含まれていません）");
    expect(driftDetail(DRIFT.items[2]!)).toBe("閲覧者（ロール「開発」では編集者）");
    expect(driftDetail(DRIFT.items[3]!)).toBe("ロール「開発」で編集者のはずが、共有されていません");
  });
});

describe("DriveShareScreen", () => {
  it("lists files and shows the empty panel until one is selected", async () => {
    render(wrap(<DriveShareScreen />, stubApi()));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    expect(screen.getByTestId("fe2-driveshare-noselection")).toBeInTheDocument();
  });

  it("selecting a file loads its permissions (owner is non-editable)", async () => {
    const user = userEvent.setup();
    render(wrap(<DriveShareScreen />, stubApi()));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await waitFor(() => expect(screen.getByTestId("fe2-driveshare-panel")).toBeInTheDocument());
    const rows = await screen.findAllByTestId("fe2-driveshare-permission");
    expect(rows.length).toBe(2);
    // owner row shows a static badge, not a role select
    expect(within(rows[0]!).queryByTestId("fe2-driveshare-role-select")).toBeNull();
    // non-owner row is editable
    expect(within(rows[1]!).getByTestId("fe2-driveshare-role-select")).toBeInTheDocument();
  });

  it("grant is disabled for an invalid email and calls grant for a valid one", async () => {
    const user = userEvent.setup();
    const grant = vi.fn((_f: string, req: { emailAddress: string; role: "reader" | "commenter" | "writer" }) =>
      Promise.resolve({ permission: { id: "p_new", type: "user" as const, role: req.role, emailAddress: req.emailAddress, displayName: null, domain: null, inherited: false } }),
    );
    render(wrap(<DriveShareScreen />, stubApi({ grant })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await screen.findByTestId("fe2-driveshare-grant");

    const submit = screen.getByTestId("fe2-driveshare-grant-submit");
    expect(submit).toBeDisabled();

    await user.type(screen.getByTestId("fe2-driveshare-grant-email"), "new@example.com");
    expect(submit).not.toBeDisabled();
    await user.click(submit);
    // confirm dialog first; the API is called only after "共有する"
    expect(grant).not.toHaveBeenCalled();
    expect(screen.getByText(/new@example.com に「閲覧者」で共有します/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "共有する" }));
    await waitFor(() => expect(grant).toHaveBeenCalledWith("fil_budget", { emailAddress: "new@example.com", role: "reader" }));
  });

  it("cancelling the grant confirm does not call grant and keeps the input", async () => {
    const user = userEvent.setup();
    const grant = vi.fn(() => Promise.reject(new Error("must not be called")));
    render(wrap(<DriveShareScreen />, stubApi({ grant: grant as never })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await screen.findByTestId("fe2-driveshare-grant");
    await user.type(screen.getByTestId("fe2-driveshare-grant-email"), "new@example.com");
    await user.click(screen.getByTestId("fe2-driveshare-grant-submit"));
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(grant).not.toHaveBeenCalled();
    expect(screen.getByTestId("fe2-driveshare-grant-email")).toHaveValue("new@example.com");
  });

  it("changing a non-owner role calls updateRole", async () => {
    const user = userEvent.setup();
    const updateRole = vi.fn((_f: string, id: string, role: "reader" | "commenter" | "writer") =>
      Promise.resolve({ permission: { ...READER, id, role } }),
    );
    render(wrap(<DriveShareScreen />, stubApi({ updateRole })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    const rows = await screen.findAllByTestId("fe2-driveshare-permission");
    const select = within(rows[1]!).getByTestId("fe2-driveshare-role-select");
    // raising to 編集者 asks first
    await user.selectOptions(select, "writer");
    expect(updateRole).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "編集者にする" }));
    await waitFor(() => expect(updateRole).toHaveBeenCalledWith("fil_budget", "p_reader", "writer"));
  });

  it("changing a role to commenter needs no confirm; cancelling the 編集者 confirm does not call updateRole", async () => {
    const user = userEvent.setup();
    const updateRole = vi.fn((_f: string, id: string, role: "reader" | "commenter" | "writer") =>
      Promise.resolve({ permission: { ...READER, id, role } }),
    );
    render(wrap(<DriveShareScreen />, stubApi({ updateRole })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    const rows = await screen.findAllByTestId("fe2-driveshare-permission");
    const select = within(rows[1]!).getByTestId("fe2-driveshare-role-select");
    await user.selectOptions(select, "commenter");
    await waitFor(() => expect(updateRole).toHaveBeenCalledWith("fil_budget", "p_reader", "commenter"));
    updateRole.mockClear();
    await user.selectOptions(select, "writer");
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(updateRole).not.toHaveBeenCalled();
  });

  it("revoke goes through the confirm dialog", async () => {
    const user = userEvent.setup();
    const revoke = vi.fn(() => Promise.resolve({ revoked: true }));
    render(wrap(<DriveShareScreen />, stubApi({ revoke })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    const rows = await screen.findAllByTestId("fe2-driveshare-permission");
    await user.click(within(rows[1]!).getByTestId("fe2-driveshare-revoke"));
    // confirm dialog appears; revoke only fires after confirming
    expect(revoke).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "剥奪する" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("fil_budget", "p_reader"));
  });

  it("an inherited permission is read-only: shows the 継承 badge + reason, no role select or revoke", async () => {
    const user = userEvent.setup();
    const revoke = vi.fn(() => Promise.resolve({ revoked: true }));
    const listPermissions = () => Promise.resolve({ fileId: "fil_budget", permissions: [OWNER, READER, INHERITED] });
    render(wrap(<DriveShareScreen />, stubApi({ revoke, listPermissions })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    const rows = await screen.findAllByTestId("fe2-driveshare-permission");
    // rows: [OWNER, READER(direct), INHERITED]
    const inheritedRow = rows[2]!;
    expect(within(inheritedRow).getByTestId("fe2-driveshare-inherited-badge")).toBeInTheDocument();
    expect(within(inheritedRow).getByTestId("fe2-driveshare-inherited-reason")).toBeInTheDocument();
    // no actionable controls on the inherited row
    expect(within(inheritedRow).queryByTestId("fe2-driveshare-revoke")).toBeNull();
    expect(within(inheritedRow).queryByTestId("fe2-driveshare-role-select")).toBeNull();
    // the direct (non-inherited) READER row still has its controls
    expect(within(rows[1]!).getByTestId("fe2-driveshare-revoke")).toBeInTheDocument();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("link sharing is locked off when the anyone permission is inherited", async () => {
    const user = userEvent.setup();
    const inheritedAnyone: SharePermission = { id: "p_anyone_inh", type: "anyone", role: "reader", emailAddress: null, displayName: null, domain: null, inherited: true };
    const listPermissions = () => Promise.resolve({ fileId: "fil_budget", permissions: [OWNER, inheritedAnyone] });
    render(wrap(<DriveShareScreen />, stubApi({ listPermissions })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    const sw = await screen.findByTestId("fe2-driveshare-link-switch");
    expect(sw).toBeDisabled();
    expect(screen.getByTestId("fe2-driveshare-link-inherited-reason")).toBeInTheDocument();
  });

  it("toggling link sharing calls setLinkSharing", async () => {
    const user = userEvent.setup();
    const setLinkSharing = vi.fn((_f: string, req: { enabled: boolean }) =>
      Promise.resolve({ fileId: "fil_budget", permissions: PERMS.permissions }),
    );
    render(wrap(<DriveShareScreen />, stubApi({ setLinkSharing })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await screen.findByTestId("fe2-driveshare-link-switch");
    await user.click(screen.getByTestId("fe2-driveshare-link-switch"));
    // turning ON asks first
    expect(setLinkSharing).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "オンにする" }));
    await waitFor(() => expect(setLinkSharing).toHaveBeenCalledWith("fil_budget", { enabled: true, role: "reader" }));
  });

  it("cancelling the link-on confirm does not call setLinkSharing", async () => {
    const user = userEvent.setup();
    const setLinkSharing = vi.fn(() => Promise.resolve({ fileId: "fil_budget", permissions: PERMS.permissions }));
    render(wrap(<DriveShareScreen />, stubApi({ setLinkSharing })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await user.click(await screen.findByTestId("fe2-driveshare-link-switch"));
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(setLinkSharing).not.toHaveBeenCalled();
  });

  it("role grant asks first; grantRole runs only after 共有する", async () => {
    const user = userEvent.setup();
    const grantRole = vi.fn((fileId: string, req: { roleId: string; driveRole: "reader" | "commenter" | "writer" }) =>
      Promise.resolve({ id: "rg_new", fileId, roleId: req.roleId, roleName: "会場", driveRole: req.driveRole, memberCount: 3, appliedCount: 3, grantedBy: "hackit@gmail.com", grantedAt: "2026-08-13T00:00:00Z" }),
    );
    render(wrap(<DriveShareScreen />, stubApi({ grantRole })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await screen.findByTestId("fe2-driveshare-role-panel");
    await user.selectOptions(await screen.findByTestId("fe2-driveshare-role-picker"), "role_venue");
    await user.click(screen.getByTestId("fe2-driveshare-role-submit"));
    // confirm dialog first; the API is not called yet
    expect(screen.getByText("ロールに共有しますか？")).toBeInTheDocument();
    expect(grantRole).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "共有する" }));
    await waitFor(() => expect(grantRole).toHaveBeenCalledWith("fil_budget", { roleId: "role_venue", driveRole: "reader" }));
  });

  it("cancelling the role grant confirm does not call grantRole and keeps the picked role", async () => {
    const user = userEvent.setup();
    const grantRole = vi.fn(() => Promise.reject(new Error("must not be called")));
    render(wrap(<DriveShareScreen />, stubApi({ grantRole: grantRole as never })));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    await screen.findByTestId("fe2-driveshare-role-panel");
    const picker = await screen.findByTestId("fe2-driveshare-role-picker");
    await user.selectOptions(picker, "role_venue");
    await user.click(screen.getByTestId("fe2-driveshare-role-submit"));
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(grantRole).not.toHaveBeenCalled();
    expect(screen.queryByText("ロールに共有しますか？")).toBeNull();
    expect(screen.getByTestId("fe2-driveshare-role-picker")).toHaveValue("role_venue");
  });
});

describe("finishRoleGrant (a role larger than one request can handle)", () => {
  it("follows the cursor to the end, reporting progress and accumulating skipped members", async () => {
    const reapply = vi.fn((_f: string, _r: string, cursor?: string) =>
      Promise.resolve(
        cursor === "c1"
          ? { ...DEV_GRANT, nextCursor: "c2", remaining: 1, skipped: [{ email: "b@x.jp", reason: "拒否" }] }
          : { ...DEV_GRANT, appliedCount: 5, invited: [{ email: "c@x.jp" }] },
      ),
    );
    const progress: number[] = [];
    const first = { ...DEV_GRANT, nextCursor: "c1", remaining: 3, skipped: [{ email: "a@x.jp", reason: "拒否" }] };

    const done = await finishRoleGrant({ reapplyRoleGrant: reapply }, first, (n) => progress.push(n));

    expect(reapply.mock.calls.map((c) => c[2])).toEqual(["c1", "c2"]);
    expect(progress).toEqual([3, 1, 0]);
    expect(done.nextCursor).toBeUndefined();
    expect(done.skipped?.map((s) => s.email)).toEqual(["a@x.jp", "b@x.jp"]);
    expect(done.invited).toEqual([{ email: "c@x.jp" }]);
  });

  it("stops instead of spinning when the cursor does not move", async () => {
    const reapply = vi.fn(() => Promise.resolve({ ...DEV_GRANT, nextCursor: "c1", remaining: 2 }));
    await finishRoleGrant({ reapplyRoleGrant: reapply }, { ...DEV_GRANT, nextCursor: "c1", remaining: 2 }, () => {});
    expect(reapply).toHaveBeenCalledTimes(1);
  });

  it("a reapply request carries the cursor as a query parameter", async () => {
    const { api, calls } = fakeApi(DEV_GRANT);
    await createDriveShareApi(api).reapplyRoleGrant("fil_budget", "role_dev", "c1");
    expect(calls[0]).toMatchObject({ method: "POST", query: { cursor: "c1" } });
  });
});

describe("ロールとの差分", () => {
  async function openBudget(api: DriveShareApi): Promise<HTMLElement> {
    const user = userEvent.setup();
    render(wrap(<DriveShareScreen />, api));
    await waitFor(() => expect(screen.getAllByTestId("fe2-driveshare-file").length).toBe(2));
    await user.click(screen.getByRole("button", { name: /予算管理/ }));
    return screen.findByTestId("fe2-driveshare-drift");
  }

  it("lists shares outside the roles, wrong roles and members without access, grouped by kind", async () => {
    const card = await openBudget(stubApi({ getShareDrift: () => Promise.resolve(DRIFT) }));
    expect(await within(card).findByTestId("fe2-driveshare-drift-badge")).toHaveTextContent("差分 4件");
    expect(within(card).getByTestId("fe2-driveshare-drift-unexpected")).toHaveTextContent("ロール外の共有（2）");
    expect(within(card).getByTestId("fe2-driveshare-drift-unexpected")).toHaveTextContent("sponsor@example.com");
    expect(within(card).getByTestId("fe2-driveshare-drift-unexpected")).toHaveTextContent("リンクを知っている全員");
    expect(within(card).getByTestId("fe2-driveshare-drift-insufficient_role")).toHaveTextContent("dev4@example.com");
    expect(within(card).getByTestId("fe2-driveshare-drift-missing")).toHaveTextContent("dev5@example.com");
    expect(within(card).queryByTestId("fe2-driveshare-drift-excess_role")).toBeNull();
  });

  it("says so when sharing matches the roles", async () => {
    const clean = await openBudget(stubApi());
    expect(await within(clean).findByTestId("fe2-driveshare-drift-clean")).toHaveTextContent("5人が一致");
  });

  it("lists what is left on a file with no role grant", async () => {
    const getShareDrift = () => Promise.resolve({ ...DRIFT, grantCount: 0, expectedCount: 0, matchedCount: 0, items: DRIFT.items.slice(0, 1) });
    const card = await openBudget(stubApi({ getShareDrift }));
    expect(await within(card).findByTestId("fe2-driveshare-drift-noroles")).toBeInTheDocument();
    expect(within(card).getByTestId("fe2-driveshare-drift-badge")).toHaveTextContent("差分 1件");
    expect(within(card).getByTestId("fe2-driveshare-drift-unexpected")).toHaveTextContent("sponsor@example.com");
  });

  it("says a file with no role grant and no shares is clean", async () => {
    const getShareDrift = () => Promise.resolve({ ...NO_DRIFT, grantCount: 0, expectedCount: 0, matchedCount: 0 });
    const card = await openBudget(stubApi({ getShareDrift }));
    expect(await within(card).findByTestId("fe2-driveshare-drift-clean")).toHaveTextContent("ロール権限は無く");
  });

  it("再チェック fetches the drift again", async () => {
    const getShareDrift = vi.fn(() => Promise.resolve(NO_DRIFT));
    const card = await openBudget(stubApi({ getShareDrift }));
    await within(card).findByTestId("fe2-driveshare-drift-clean");
    await userEvent.click(within(card).getByTestId("fe2-driveshare-drift-refresh"));
    await waitFor(() => expect(getShareDrift).toHaveBeenCalledTimes(2));
  });
});

describe("Drive共有 > 設定 > Google アカウント", () => {
  const CONNECTED = {
    accounts: [
      { id: "secret", kind: "secret" as const, email: "hackit@gmail.com", connectedAt: null, connectedBy: null, active: false, needsReconnect: false },
      { id: "dga_main", kind: "connected" as const, email: "hackit.drive@gmail.com", connectedAt: "2026-10-01T09:00:00Z", connectedBy: "usr_1", active: true, needsReconnect: false },
    ],
    canConnect: true,
  };

  it("an admin opens the settings dialog from the header and sees the accounts", async () => {
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(CONNECTED) })));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-email-dga_main")).toHaveTextContent("hackit.drive@gmail.com");
    expect(screen.getByTestId("fe2-driveshare-google-active-dga_main")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-driveshare-google-add")).toBeEnabled();
  });

  it("「設定」= 無効 (no settings keys, even with identity:admin) gets no settings entry", async () => {
    render(wrap(<DriveShareScreen />, stubApi(), editorPermissions("driveshare", ["drive:read", "drive:write", "identity:admin"])));
    await screen.findByText("Hackit 2026 共有");
    expect(screen.queryByTestId("fe2-driveshare-settings-open")).not.toBeInTheDocument();
  });

  it("「設定」= 閲覧 opens the list read-only: no add / switch / remove", async () => {
    const perms = editorPermissions("driveshare", ["drive:read", "drive:write", "drive:settings_view"]);
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(CONNECTED) }), perms));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-email-dga_main")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-driveshare-google-read-only")).toBeInTheDocument();
    expect(screen.queryByTestId("fe2-driveshare-google-add")).not.toBeInTheDocument();
    expect(screen.queryByTestId("fe2-driveshare-google-switch-secret")).not.toBeInTheDocument();
  });

  it("「設定」= 編集 on a Drive共有 閲覧 role is capped at 閲覧", async () => {
    const perms = viewerPermissions("driveshare", ["drive:read", "drive:settings_view", "drive:settings_edit"]);
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(CONNECTED) }), perms));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-read-only")).toBeInTheDocument();
    expect(screen.queryByTestId("fe2-driveshare-google-add")).not.toBeInTheDocument();
  });

  it("without the server OAuth setup, adding is disabled with the reason", async () => {
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve({ ...CONNECTED, canConnect: false }) })));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-unconfigured")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-driveshare-google-add")).toBeDisabled();
  });

  it("adding sends Google back to /driveshare", async () => {
    const startGoogleConnect = vi.fn(() => new Promise<{ authUrl: string }>(() => {}));
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(CONNECTED), startGoogleConnect })));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-google-add"));
    expect(startGoogleConnect).toHaveBeenCalledWith(`${window.location.origin}/driveshare`, undefined);
  });

  it("an account without calendar access offers 再接続 with its address preselected", async () => {
    const noCalendar = {
      ...CONNECTED,
      accounts: CONNECTED.accounts.map((a) => (a.id === "dga_main" ? { ...a, calendarMissing: true } : a)),
    };
    const startGoogleConnect = vi.fn(() => new Promise<{ authUrl: string }>(() => {}));
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(noCalendar), startGoogleConnect })));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-calendar-missing-warning")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-driveshare-google-no-calendar-dga_main")).toHaveTextContent("カレンダー権限なし");
    await userEvent.click(screen.getByTestId("fe2-driveshare-google-reconnect-dga_main"));
    expect(startGoogleConnect).toHaveBeenCalledWith(`${window.location.origin}/driveshare`, "hackit.drive@gmail.com");
  });

  it("an account without Meet settings access offers 再接続 so Meet links can be opened to anyone", async () => {
    const noMeet = {
      ...CONNECTED,
      accounts: CONNECTED.accounts.map((a) => (a.id === "dga_main" ? { ...a, meetMissing: true } : a)),
    };
    const startGoogleConnect = vi.fn(() => new Promise<{ authUrl: string }>(() => {}));
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(noMeet), startGoogleConnect })));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-meet-missing-warning")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-driveshare-google-no-meet-dga_main")).toHaveTextContent("Meet 権限なし");
    await userEvent.click(screen.getByTestId("fe2-driveshare-google-reconnect-dga_main"));
    expect(startGoogleConnect).toHaveBeenCalledWith(`${window.location.origin}/driveshare`, "hackit.drive@gmail.com");
  });

  it("returning from Google to /driveshare?code&state opens the dialog and completes the add", async () => {
    window.history.replaceState(null, "", "/driveshare?code=c1&state=s1");
    const completeGoogleConnect = vi.fn(() => Promise.resolve(CONNECTED));
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(CONNECTED), completeGoogleConnect })));
    await waitFor(() => expect(completeGoogleConnect).toHaveBeenCalledWith("c1", "s1"));
    expect(screen.getByTestId("fe2-driveshare-settings")).toBeInTheDocument();
    expect(window.location.search).toBe("");
    window.history.replaceState(null, "", "/");
  });

  it("an account without Meet records access says 再連携が必要 and offers 再接続", async () => {
    const noRecords = {
      ...CONNECTED,
      accounts: CONNECTED.accounts.map((a) => (a.id === "dga_main" ? { ...a, attendanceMissing: true } : a)),
    };
    const startGoogleConnect = vi.fn(() => new Promise<{ authUrl: string }>(() => {}));
    render(wrap(<DriveShareScreen />, stubApi({ getGoogleAccounts: () => Promise.resolve(noRecords), startGoogleConnect })));
    await userEvent.click(await screen.findByTestId("fe2-driveshare-settings-open"));
    expect(await screen.findByTestId("fe2-driveshare-google-attendance-missing-warning")).toHaveTextContent("再連携が必要です");
    expect(screen.getByTestId("fe2-driveshare-google-no-attendance-dga_main")).toHaveTextContent("再連携が必要");
    await userEvent.click(screen.getByTestId("fe2-driveshare-google-reconnect-dga_main"));
    expect(startGoogleConnect).toHaveBeenCalled();
  });

  it("a 「Googleと連携」 return (lnk_ state) is not an account connect (the shell finishes it)", async () => {
    window.history.replaceState(null, "", "/driveshare?code=c9&state=lnk_abc");
    const completeGoogleConnect = vi.fn(() => Promise.resolve(CONNECTED));
    render(wrap(<DriveShareScreen />, stubApi({ completeGoogleConnect })));
    await screen.findByTestId("fe2-driveshare");
    expect(completeGoogleConnect).not.toHaveBeenCalled();
    expect(screen.queryByTestId("fe2-driveshare-settings")).toBeNull();
    window.history.replaceState(null, "", "/");
  });

  it("the api adapter hits /api/v1/driveshare/google-account", async () => {
    const { api, calls } = fakeApi();
    const drive = createDriveShareApi(api);
    await drive.getGoogleAccounts();
    await drive.startGoogleConnect("https://x.example/driveshare", "a@example.com");
    await drive.switchGoogleAccount("dga_1");
    await drive.removeGoogleAccount("dga_1");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/v1/driveshare/google-account",
      "POST /api/v1/driveshare/google-account/connect",
      "POST /api/v1/driveshare/google-account/active",
      "DELETE /api/v1/driveshare/google-account/accounts/dga_1",
    ]);
    expect(calls[1]?.body).toEqual({ redirectUri: "https://x.example/driveshare", loginHint: "a@example.com" });
  });
});
