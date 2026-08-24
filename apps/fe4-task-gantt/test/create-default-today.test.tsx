import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { common } from "@dub/types";
import { TaskCreateModal } from "../src/components/TaskCreateModal";
import { MyTaskCreateModal } from "../src/components/MyTaskCreateModal";
import { todayDateInput } from "../src/domain/task-form";

// 追加FB（判断32）: 新規タスク作成モーダルは、開いたとき開始日/終了日を既定で「今日」に
// 初期化する（ガント「作成」・マイタスク「発行」の両方）。編集（詳細パネル）は別コンポーネントで
// 既存値を尊重するため対象外。
const EVT = "evt_1" as common.EventId;

describe("todayDateInput()", () => {
  it("ローカル日付を yyyy-mm-dd（ゼロ埋め）で返す", () => {
    expect(todayDateInput(new Date(2026, 0, 3))).toBe("2026-01-03");
    expect(todayDateInput(new Date(2026, 11, 25))).toBe("2026-12-25");
    // 既定引数 = 実際の今日。フォーマットだけ検証。
    expect(todayDateInput()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("新規作成モーダルは開始日/終了日を今日で初期化する", () => {
  it("ガント作成モーダル: 開始日=終了日=今日", () => {
    render(
      <TaskCreateModal
        open
        onClose={() => {}}
        users={[]}
        teams={[]}
        parentOptions={[]}
        scopeTasks={[]}
        eventId={EVT}
        onCreate={async () => {}}
      />,
    );
    const today = todayDateInput();
    expect((screen.getByTestId("fe4-create-start") as HTMLInputElement).value).toBe(today);
    expect((screen.getByTestId("fe4-create-due") as HTMLInputElement).value).toBe(today);
  });

  it("マイタスク発行モーダル: 開始日=終了日=今日", () => {
    render(
      <MyTaskCreateModal
        open
        onClose={() => {}}
        events={[{ id: EVT, name: "E" }]}
        people={[]}
        teams={[]}
        onCreate={async () => {}}
      />,
    );
    const today = todayDateInput();
    expect((screen.getByTestId("fe4-mytask-create-start") as HTMLInputElement).value).toBe(today);
    expect((screen.getByTestId("fe4-mytask-create-due") as HTMLInputElement).value).toBe(today);
  });
});
