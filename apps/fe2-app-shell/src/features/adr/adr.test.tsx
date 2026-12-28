// イベント ADR 一覧のテスト：表示・状態の絞り込み・空・エラー。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { AdrApiProvider } from "./adrApi.tsx";
import type { AdrApi } from "./adrApi.tsx";
import { AdrListScreen } from "./AdrListScreen.tsx";
import { adrLabel, type AdrItem } from "./adrTypes.ts";

const adr = (over: Partial<AdrItem> = {}): AdrItem => ({
  id: "adr_1", eventId: "evt_1", seq: 1, originalNo: null, title: "会場を A 館にする", status: "draft",
  decision: "A 館で行う", reason: "広さ", authorId: "usr_1", approverId: null, supersedesId: null,
  submittedAt: null, decidedAt: null, version: 1, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z", ...over,
});

function mount(api: AdrApi) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdrApiProvider value={api}><AdrListScreen eventId="evt_1" /></AdrApiProvider>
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
