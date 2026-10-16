// メール名簿 ↔ 運営メンバー 紐付け (逆方向) の回帰テスト。UserListPage の「運営メンバー」列と
// MemberLinkDialog を、契約準拠の in-memory mock 越しに検証する:
//  - 未紐付けメールに「運営メンバーと紐付け」ボタン / 紐付け済みメールに運営メンバー名バッジ
//  - ダイアログで運営メンバーを選択→紐付け→楽観的に列へ反映
//  - 既に別アカウントに紐付いた運営メンバーはピッカーで選択不可 (1:1 ガード)
//  - 紐付け解除でボタンへ戻る
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UserListPage } from "../src/components/UserListPage";
import { createMockClient } from "../src/api/mockClient";
import { presentError } from "../src/lib/errorDisplay";
import { renderWithProviders, makeMe } from "./renderWithProviders";

describe("メール名簿 ↔ 運営メンバー 紐付け", () => {
  it("未紐付けメールにボタン・紐付け済みメールに運営メンバー名バッジを表示", async () => {
    renderWithProviders(<UserListPage />);
    // Bob は member_bob(佐藤 太郎)に紐付け済み → バッジ
    const bobCell = await screen.findByTestId("fe7-users-member-user_bob");
    expect(within(bobCell).getByText("佐藤 太郎")).toBeInTheDocument();
    // Carol は未紐付け → ボタン
    expect(await screen.findByTestId("fe7-users-member-link-user_carol")).toBeInTheDocument();
  });

  it("運営メンバーを選択して紐付けると列に反映され、解除で戻る", async () => {
    const user = userEvent.setup();
    renderWithProviders(<UserListPage />);
    await user.click(await screen.findByTestId("fe7-users-member-link-user_carol"));

    // ダイアログ: 既に紐付け済みの佐藤 太郎(member_bob)は選択不可
    const dialog = await screen.findByTestId("fe7-member-link-dialog");
    expect(within(dialog).getByTestId("fe7-member-link-option-member_bob")).toBeDisabled();

    // 山田 花子 を選び紐付け
    await user.click(within(dialog).getByTestId("fe7-member-link-option-member_hanako"));
    await user.click(within(dialog).getByTestId("fe7-member-link-confirm"));

    const carolCell = await screen.findByTestId("fe7-users-member-user_carol");
    await waitFor(() => expect(within(carolCell).getByText("山田 花子")).toBeInTheDocument());

    // 解除 → ボタンへ戻る
    await user.click(within(carolCell).getByTestId("fe7-users-member-unlink-user_carol"));
    await waitFor(() => expect(screen.getByTestId("fe7-users-member-link-user_carol")).toBeInTheDocument());
  });

  // 回帰(本命): 別画面(運営メンバー/運営名簿 は同じ /members/overview を別キーでキャッシュする)
  // で同じメンバーが更新されると手元の version が古くなり、紐付けが 409
  // MEMBER_VERSION_CONFLICT で落ちていた。最新 version を取り直して1回だけ再試行する。
  it("他画面で version が進んでいても紐付けは成功する (409 を自動回復)", async () => {
    const user = userEvent.setup();
    const me = makeMe(["identity:read", "identity:admin", "audit:read", "event:read"]);
    const client = createMockClient({ me });
    renderWithProviders(<UserListPage />, { client, me });
    await screen.findByTestId("fe7-users-member-link-user_carol");

    // 画面の裏で member_hanako が更新され version が 1 -> 2 になる (退任反映・参加届の
    // 反映確定・fe2 側の編集などで実際に起きる)。UI のキャッシュは version 1 のまま。
    await client.patch("/api/v1/members/people/member_hanako", { version: 1, status: "added" });

    await user.click(screen.getByTestId("fe7-users-member-link-user_carol"));
    const dialog = await screen.findByTestId("fe7-member-link-dialog");
    await user.click(within(dialog).getByTestId("fe7-member-link-option-member_hanako"));
    await user.click(within(dialog).getByTestId("fe7-member-link-confirm"));

    const carolCell = await screen.findByTestId("fe7-users-member-user_carol");
    await waitFor(() => expect(within(carolCell).getByText("山田 花子")).toBeInTheDocument());
  });

  it("409 はサーバの英語生文ではなく日本語で説明する", () => {
    expect(presentError({ error: { code: "MEMBER_VERSION_CONFLICT", message: "Version conflict for member_x", retryable: false } })).toEqual({
      kind: "conflict",
      message: "ほかの画面で同じメンバーが更新されていました。最新の状態を再取得したので、もう一度お試しください",
    });
    const linked = presentError({
      error: { code: "MEMBER_IDENTITY_ALREADY_LINKED", message: "identity user user_x is already linked to another member", retryable: false },
    });
    expect(linked.kind).toBe("conflict");
    expect("message" in linked && linked.message).toContain("既に別の運営メンバーに紐付いています");
  });

  // 回帰: 紐付けの UI ゲートは member-service の requireMembersEdit と同条件
  // (運営メンバー=編集 AND identity:admin)。ロール管理=編集 だけの管理者にボタンを見せると
  // 押した瞬間 403 になる("紐づけようとするとエラー"の原因)。
  it("ロール管理=編集でも運営メンバーが無効なら紐付け/解除を出さず理由を出す", async () => {
    renderWithProviders(<UserListPage />, {
      me: makeMe(["identity:read", "identity:admin", "app:admin:view", "app:admin:edit"], { exact: true }),
    });
    const bobCell = await screen.findByTestId("fe7-users-member-user_bob");
    expect(within(bobCell).getByText("佐藤 太郎")).toBeInTheDocument(); // 閲覧はできる
    expect(within(bobCell).queryByTestId("fe7-users-member-unlink-user_bob")).not.toBeInTheDocument();
    expect(screen.queryByTestId("fe7-users-member-link-user_carol")).not.toBeInTheDocument();
    // なぜ押せないのかが分かる
    expect(await screen.findByTestId("fe7-users-member-link-forbidden")).toBeInTheDocument();
  });

  it("read-only ユーザーには紐付け/解除ボタンを出さない (identity:admin 限定)", async () => {
    renderWithProviders(<UserListPage />, { me: makeMe(["identity:read"]) });
    // 紐付け済みメンバー名は読めるが、操作ボタンは出ない
    const bobCell = await screen.findByTestId("fe7-users-member-user_bob");
    expect(within(bobCell).getByText("佐藤 太郎")).toBeInTheDocument();
    expect(within(bobCell).queryByTestId("fe7-users-member-unlink-user_bob")).not.toBeInTheDocument();
    expect(screen.queryByTestId("fe7-users-member-link-user_carol")).not.toBeInTheDocument();
  });
});
