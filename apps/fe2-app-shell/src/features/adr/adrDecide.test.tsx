// ADR の提出ダイアログ・確定/差し戻しパネルのテスト。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AdrDecidePanel, canDecideAdr } from "./AdrDecidePanel.tsx";
import { AdrSubmitDialog, submitBlocker, type AdrApprover } from "./AdrSubmitDialog.tsx";
import type { AdrItem } from "./adrTypes.ts";

const adr = (over: Partial<AdrItem> = {}): AdrItem => ({
  id: "adr_1", eventId: "evt_1", seq: 1, originalNo: null, title: "会場を A 館にする", status: "draft",
  decision: "A 館で行う", reason: "広さ", authorId: "usr_1", approverId: null, supersedesId: null,
  submittedAt: null, decidedAt: null, version: 1, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z", ...over,
});
const approvers: AdrApprover[] = [{ id: "usr_9", name: "山田", roleLabel: "統括リーダー" }, { id: "usr_8", name: "鈴木" }];

describe("submitBlocker", () => {
  it("下書きで決定内容と理由があれば止めない", () => expect(submitBlocker(adr())).toBeNull());
  it("下書き以外・空の決定・空の理由は止める", () => {
    expect(submitBlocker(adr({ status: "submitted" }))).not.toBeNull();
    expect(submitBlocker(adr({ decision: " " }))).toContain("決定内容");
    expect(submitBlocker(adr({ reason: "" }))).toContain("理由");
  });
});

describe("AdrSubmitDialog", () => {
  it("承認者を選ぶまで提出できず、選ぶと onSubmit に渡して閉じる", async () => {
    const onSubmit = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<AdrSubmitDialog adr={adr()} approvers={approvers} onSubmit={onSubmit} onClose={onClose} />);
    expect(screen.getByTestId("fe2-adr-submit-send")).toBeDisabled();
    fireEvent.change(screen.getByTestId("fe2-adr-submit-approver"), { target: { value: "usr_9" } });
    fireEvent.click(screen.getByTestId("fe2-adr-submit-send"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ adr: adr(), approverId: "usr_9" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("決定内容が空なら理由を出して提出できない", () => {
    render(<AdrSubmitDialog adr={adr({ decision: "" })} approvers={approvers} onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId("fe2-adr-submit-blocker")).toHaveTextContent("決定内容");
    expect(screen.getByTestId("fe2-adr-submit-send")).toBeDisabled();
  });

  it("候補がいなければその旨を出す", () => {
    render(<AdrSubmitDialog adr={adr()} approvers={[]} onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId("fe2-adr-submit-no-approver")).toBeInTheDocument();
  });

  it("失敗したらエラーを出して開いたまま", async () => {
    const onClose = vi.fn();
    render(<AdrSubmitDialog adr={adr({ approverId: "usr_9" })} approvers={approvers} onSubmit={async () => { throw new Error("x"); }} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("fe2-adr-submit-send"));
    expect(await screen.findByTestId("fe2-adr-submit-error")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("canDecideAdr", () => {
  const sub = adr({ status: "submitted", approverId: "usr_9" });
  it("指名された承認者本人か identity:admin だけ", () => {
    expect(canDecideAdr(sub, { id: "usr_9", isIdentityAdmin: false })).toBe(true);
    expect(canDecideAdr(sub, { id: "usr_2", isIdentityAdmin: true })).toBe(true);
    expect(canDecideAdr(sub, { id: "usr_2", isIdentityAdmin: false })).toBe(false);
  });
  it("提出済み以外では出さない", () => {
    expect(canDecideAdr(adr({ status: "draft", approverId: "usr_9" }), { id: "usr_9", isIdentityAdmin: true })).toBe(false);
    expect(canDecideAdr(adr({ status: "decided", approverId: "usr_9" }), { id: "usr_9", isIdentityAdmin: true })).toBe(false);
  });
});

describe("AdrDecidePanel", () => {
  const sub = adr({ status: "submitted", approverId: "usr_9" });
  const me = { id: "usr_9", isIdentityAdmin: false };

  it("権限が無ければ何も出さない", () => {
    const { container } = render(<AdrDecidePanel adr={sub} user={{ id: "usr_2", isIdentityAdmin: false }} onApprove={vi.fn()} onReturn={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("確定を押すと onApprove", async () => {
    const onApprove = vi.fn(async () => undefined);
    render(<AdrDecidePanel adr={sub} user={me} onApprove={onApprove} onReturn={vi.fn()} />);
    fireEvent.click(screen.getByTestId("fe2-adr-approve"));
    await waitFor(() => expect(onApprove).toHaveBeenCalledWith(sub));
  });

  it("差し戻しは理由が空だと送れず、入れると理由つきで onReturn", async () => {
    const onReturn = vi.fn(async () => undefined);
    render(<AdrDecidePanel adr={sub} user={me} onApprove={vi.fn()} onReturn={onReturn} />);
    fireEvent.click(screen.getByTestId("fe2-adr-return-open"));
    expect(screen.getByTestId("fe2-adr-return-send")).toBeDisabled();
    fireEvent.change(screen.getByTestId("fe2-adr-return-reason"), { target: { value: "  理由を足して  " } });
    fireEvent.click(screen.getByTestId("fe2-adr-return-send"));
    await waitFor(() => expect(onReturn).toHaveBeenCalledWith({ adr: sub, reason: "理由を足して" }));
  });

  it("確定に失敗したらエラーを出す", async () => {
    render(<AdrDecidePanel adr={sub} user={me} onApprove={async () => { throw new Error("x"); }} onReturn={vi.fn()} />);
    fireEvent.click(screen.getByTestId("fe2-adr-approve"));
    expect(await screen.findByTestId("fe2-adr-decide-error")).toBeInTheDocument();
  });
});
