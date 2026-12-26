// B-86・T-1292：AI の弱点の見せ方。日付・数字の注意／出典なしの注意／質問のヒント／placeholder。
// 質問欄は AI_CHAT_AVAILABLE が false の間は閉じるので、このファイルでは true に差し替えて見る。
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { event } from "@dub/types";

vi.mock("../src/lib/aiDigestRelease", async (orig) => ({
  ...(await orig<typeof import("../src/lib/aiDigestRelease")>()),
  AI_CHAT_AVAILABLE: true,
}));

import {
  EventAiDigestPanel,
  EventAiDigestSummary,
  askPlaceholder,
  shouldShowNoSourceNotice,
} from "../src/components/EventAiDigestPanel";
import { createMockEventApi } from "../src/api/mockData";
import type { EventApi } from "../src/api/eventApi";
import { renderWithProviders, resetAuth, setAuth } from "./util";

const ADMIN = ["identity:admin", "event:read", "event:write", "event:admin"] as const;
const ON = { enabled: true, provider: { id: "local:mac-mini", status: "online" as const } };
const DIGEST: event.EventDigest = {
  eventId: "evt_1",
  lines: [{ text: "タスク「会場予約」期限 2026-08-05（遅れ）", source: "tasks", link: "/tasks/t1" }],
  discrepancies: [],
  model: "fake",
  trigger: "manual",
  generatedAt: "2026-08-09T00:00:00.000Z",
};

function apiWith(state: event.GetEventDigestResponse, ask?: event.AskEventResponse): EventApi {
  const base = createMockEventApi();
  return {
    ...base,
    getEventDigest: async () => state,
    askEvent: async () => ask ?? { status: "offline", answer: null, sources: [] },
  };
}

async function ask(api: EventApi) {
  setAuth([...ADMIN]);
  renderWithProviders(<EventAiDigestPanel eventId="evt_1" canRun />, { api });
  await waitFor(() => expect(screen.getByTestId("fe3-ai-ask")).toBeTruthy());
  const input = screen.getByTestId("fe3-ai-ask-input") as HTMLTextAreaElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value: "開催日は？" } });
  fireEvent.click(screen.getByTestId("fe3-ai-ask-submit"));
}

afterEach(() => resetAuth());

describe("弱点の注意（T-1292）", () => {
  it("要約に日付・数字の注意が常に出る（パネルとシェルの要約の両方）", async () => {
    setAuth([...ADMIN]);
    renderWithProviders(<EventAiDigestPanel eventId="evt_1" canRun />, { api: apiWith({ ...ON, digest: DIGEST }) });
    await waitFor(() => expect(screen.getByTestId("fe3-ai-accuracy")).toBeTruthy());
    expect(screen.getByTestId("fe3-ai-accuracy").textContent).toContain("日付や数字を間違えることがあります");
    expect(screen.getByTestId("fe3-ai-accuracy").textContent).toContain("出典リンク");
  });

  it("シェルの要約（EventAiDigestSummary）にも出る", async () => {
    setAuth([...ADMIN]);
    renderWithProviders(<EventAiDigestSummary eventId="evt_1" idPrefix="side" />, { api: apiWith({ ...ON, digest: DIGEST }) });
    await waitFor(() => expect(screen.getByTestId("side-accuracy")).toBeTruthy());
  });

  it("質問欄の label の下にヒントが出る", async () => {
    setAuth([...ADMIN]);
    renderWithProviders(<EventAiDigestPanel eventId="evt_1" canRun />, { api: apiWith({ ...ON, digest: DIGEST }) });
    await waitFor(() => expect(screen.getByTestId("fe3-ai-ask-hint")).toBeTruthy());
    expect(screen.getByTestId("fe3-ai-ask-hint").textContent).toBe("1つの項目について聞くと、出典が付きやすくなります（例：開催日は？）");
  });

  it("答え（出典あり）：日付・数字の注意は出る・出典なしの注意は出ない", async () => {
    await ask(
      apiWith(
        { ...ON, digest: DIGEST },
        { status: "answered", answer: "開催日は 2027/9/13 です。", sources: [{ label: "開催日", link: "/events/evt_1" }] },
      ),
    );
    await waitFor(() => expect(screen.getByTestId("fe3-ai-answer")).toBeTruthy());
    expect(screen.getByTestId("fe3-ai-answer-accuracy").textContent).toContain("日付や数字を間違えることがあります");
    expect(screen.queryByTestId("fe3-ai-no-source")).toBeNull();
  });

  it("答え（出典なし・分かりません以外）：出典なしの注意が出る", async () => {
    await ask(apiWith({ ...ON, digest: DIGEST }, { status: "answered", answer: "会場は金沢工業大学で、定員は 3000 人です。", sources: [] }));
    await waitFor(() => expect(screen.getByTestId("fe3-ai-no-source")).toBeTruthy());
    expect(screen.getByTestId("fe3-ai-no-source").textContent).toContain("出典がありません");
  });

  it("答え（分かりません）：出典が空でも出典なしの注意は出さない", async () => {
    await ask(apiWith({ ...ON, digest: DIGEST }, { status: "answered", answer: "分かりません", sources: [] }));
    await waitFor(() => expect(screen.getByTestId("fe3-ai-answer")).toBeTruthy());
    expect(screen.queryByTestId("fe3-ai-no-source")).toBeNull();
  });

  it("shouldShowNoSourceNotice：answered・出典なし・分かりません以外だけ true", () => {
    expect(shouldShowNoSourceNotice({ status: "answered", answer: "x", sources: [] })).toBe(true);
    expect(shouldShowNoSourceNotice({ status: "answered", answer: "x", sources: [{}] })).toBe(false);
    expect(shouldShowNoSourceNotice({ status: "answered", answer: "それは分かりません。", sources: [] })).toBe(false);
    expect(shouldShowNoSourceNotice({ status: "offline", answer: null, sources: [] })).toBe(false);
  });

  it("placeholder は止まりの枠の文言とそろう", async () => {
    expect(askPlaceholder("disabled")).toBe("AI機能は使えません");
    expect(askPlaceholder("offline")).toBe("サーバーが停止しているため使えません");
    expect(askPlaceholder(null)).toContain("例:");
    setAuth([...ADMIN]);
    renderWithProviders(<EventAiDigestPanel eventId="evt_1" canRun />, {
      api: apiWith({ enabled: true, provider: { id: "local:mac-mini", status: "offline" }, digest: DIGEST }),
    });
    await waitFor(() => expect((screen.getByTestId("fe3-ai-ask-input") as HTMLTextAreaElement).placeholder).toBe("サーバーが停止しているため使えません"));
    expect(screen.getByTestId("fe3-ai-stopped").textContent).toBe("サーバーが停止しているため使えません");
  });
});
