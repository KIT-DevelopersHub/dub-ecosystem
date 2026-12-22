// Header AI panel question (T-1020) and the waiting line in front of the Mac mini (T-1021).
import { describe, it, expect } from "vitest";
import { makeDeps, call, createApp, fakeAuthz } from "./harness";
import {
  createFakeProvider,
  createOfflineProvider,
} from "../src/digest/providers";
import { createRelayProvider } from "../src/digest/relay-provider";
import { InMemoryDigestRepo } from "../src/digest/repo";
import { createSerialLine, LineFullError } from "../src/digest/line";
import { REDACTED } from "../src/digest/pii";
import type { ChatInput, DigestDeps, LlmProvider } from "../src/digest/types";

function digestDeps(over: Partial<DigestDeps> = {}): DigestDeps {
  return {
    enabled: true,
    provider: createFakeProvider(),
    collectors: [],
    repo: new InMemoryDigestRepo(),
    ...over,
  };
}

function recordingProvider(
  answer = "こんにちは",
): LlmProvider & { seen: ChatInput[] } {
  const seen: ChatInput[] = [];
  return {
    ...createFakeProvider(),
    id: "rec",
    seen,
    async chat(input) {
      seen.push(input);
      return { answer };
    },
  };
}

describe("POST /ai/ask (header AI panel)", () => {
  it("flag OFF => disabled (「AI機能は使えません」), nothing called", async () => {
    const provider = recordingProvider();
    const app = createApp(
      makeDeps({ digest: digestDeps({ enabled: false, provider }) }),
    );
    const res = await call(app, "POST", "/ai/ask", {
      body: { question: "使い方は？" },
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ status: "disabled", answer: null, sources: [] });
    expect(provider.seen).toHaveLength(0);
  });

  it("no digest deps at all => disabled", async () => {
    const app = createApp(makeDeps({}));
    expect(
      (await call(app, "POST", "/ai/ask", { body: { question: "使い方は？" } }))
        .json.status,
    ).toBe("disabled");
  });

  it("enabled but the Mac mini is offline => offline (「サーバーが停止しているため使えません」)", async () => {
    const app = createApp(
      makeDeps({ digest: digestDeps({ provider: createOfflineProvider() }) }),
    );
    expect(
      (await call(app, "POST", "/ai/ask", { body: { question: "使い方は？" } }))
        .json,
    ).toEqual({ status: "offline", answer: null, sources: [] });
  });

  it("answers in text; only the question and the screen name reach the model (redacted)", async () => {
    const provider = recordingProvider("タスクは右上の＋から作れます。");
    const app = createApp(makeDeps({ digest: digestDeps({ provider }) }));
    const res = await call(app, "POST", "/ai/ask", {
      body: {
        question: "a@example.com に送るタスクの作り方は？",
        screen: "タスク",
        extra: { roster: ["x"] },
      },
    });
    expect(res.json).toEqual({
      status: "answered",
      answer: "タスクは右上の＋から作れます。",
      sources: [],
    });
    expect(provider.seen).toEqual([
      { question: `${REDACTED} に送るタスクの作り方は？`, screen: "タスク" },
    ]);
  });

  it("any signed-in member may ask — no app key needed; signed-out is refused", async () => {
    const deps = makeDeps({ digest: digestDeps(), ...fakeAuthz([]) });
    const app = createApp(deps);
    expect(
      (await call(app, "POST", "/ai/ask", { body: { question: "こんにちは" } }))
        .json.status,
    ).toBe("answered");
    expect(
      (
        await call(app, "POST", "/ai/ask", {
          userId: null,
          body: { question: "こんにちは" },
        })
      ).status,
    ).toBe(401);
  });

  it("an empty or oversized question is a 400", async () => {
    const app = createApp(makeDeps({ digest: digestDeps() }));
    expect(
      (await call(app, "POST", "/ai/ask", { body: { question: " " } })).status,
    ).toBe(400);
    expect(
      (
        await call(app, "POST", "/ai/ask", {
          body: { question: "あ".repeat(501) },
        })
      ).status,
    ).toBe(400);
  });

  it("an empty answer from the model counts as stopped, not as a blank reply", async () => {
    const app = createApp(
      makeDeps({ digest: digestDeps({ provider: recordingProvider("  ") }) }),
    );
    expect(
      (await call(app, "POST", "/ai/ask", { body: { question: "こんにちは" } }))
        .json.status,
    ).toBe("offline");
  });
});

describe("relay provider: chat + errors from the Mac mini", () => {
  it("chat forwards only question + screen over op=chat", async () => {
    const bodies: unknown[] = [];
    const stub = {
      fetch: async (_url: string, init?: { body?: string }) => {
        bodies.push(JSON.parse(init?.body ?? "null"));
        return Response.json({ answer: "はい" });
      },
    };
    const out = await createRelayProvider(stub).chat({
      question: "q",
      screen: "ホーム",
    });
    expect(out).toEqual({ answer: "はい" });
    expect(bodies).toEqual([
      { op: "chat", payload: { question: "q", screen: "ホーム" } },
    ]);
  });

  it("agent error (502: model crashed / out of memory) and 503 both mean stopped", async () => {
    for (const status of [502, 503]) {
      const stub = { fetch: async () => new Response("{}", { status }) };
      await expect(
        createRelayProvider(stub).chat({ question: "q", screen: "" }),
      ).rejects.toThrow(/offline/);
    }
  });
});

describe("waiting line (one request at a time to the Mac mini)", () => {
  it("runs jobs one after another, in arrival order", async () => {
    const line = createSerialLine(10);
    const log: string[] = [];
    let release!: () => void;
    const first = line.run(async () => {
      log.push("1 start");
      await new Promise<void>((r) => (release = r));
      log.push("1 end");
      return 1;
    });
    const second = line.run(async () => {
      log.push("2 start");
      return 2;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["1 start"]);
    expect(line.size()).toBe(2);
    release();
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(log).toEqual(["1 start", "1 end", "2 start"]);
    expect(line.size()).toBe(0);
  });

  it("a failed job does not block the next one", async () => {
    const line = createSerialLine(10);
    const a = line.run(async () => {
      throw new Error("boom");
    });
    const b = line.run(async () => "ok");
    await expect(a).rejects.toThrow("boom");
    expect(await b).toBe("ok");
  });

  it("refuses beyond the limit", async () => {
    const line = createSerialLine(2);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const a = line.run(() => hold);
    const b = line.run(async () => undefined);
    await expect(line.run(async () => undefined)).rejects.toBeInstanceOf(
      LineFullError,
    );
    release();
    await a;
    await b;
    expect(line.size()).toBe(0);
  });
});
