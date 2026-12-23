// The Mac mini provider: forwards summarize/ask to the EventDigestHub Durable Object,
// which relays them over the WebSocket the Mac mini dialed OUT (same shape as
// services/commander-relay — no inbound port on the Mac mini). No agent connected =>
// offline => the UI shows 「停止中」.
import type { event } from "@dub/types";
import { ProviderOfflineError, type AskInput, type AskOutput, type ChatInput, type ChatOutput, type LlmProvider, type SummarizeInput } from "./types";

/** The slice of a DurableObjectStub this provider needs (fetch only; fakeable in tests). */
export interface HubStub {
  fetch(input: string, init?: { method?: string; body?: string; headers?: Record<string, string> }): Promise<Response>;
}

/** Bounds on what one question carries to the Mac mini (prompt size = answer time; the gateway cuts at 15 s). */
const ASK_ITEMS_MAX = 30;
const ASK_ITEM_TEXT_MAX = 200;

export function createRelayProvider(stub: HubStub, model = "local:mac-mini"): LlmProvider {
  async function rpc<T>(op: "summarize" | "ask" | "chat", payload: unknown): Promise<T> {
    const res = await stub.fetch("https://event-digest-hub/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, payload }),
    });
    // 503 = no agent / timed out / line full. 502 = the agent answered with an error (the
    // local model crashed, ran out of memory, …). Both are 「サーバーが停止しているため使えません」
    // to the member (T-1021: memory pressure is the same as stopped).
    if (res.status === 503 || res.status === 502) throw new ProviderOfflineError();
    if (!res.ok) throw new Error(`relay ${op} failed: ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    id: model,
    async status() {
      try {
        const res = await stub.fetch("https://event-digest-hub/status");
        const body = (await res.json()) as { agentOnline?: boolean };
        return body.agentOnline ? "online" : "offline";
      } catch {
        return "offline";
      }
    },
    async summarize(input: SummarizeInput): Promise<event.EventDigestLine[]> {
      const r = await rpc<{ lines?: event.EventDigestLine[] }>("summarize", input);
      return Array.isArray(r.lines) ? r.lines : [];
    },
    async ask(input: AskInput): Promise<AskOutput> {
      // T-1144: send the event's already-filtered, already-redacted digest items (same ones the
      // summary reads: no mail bodies / chat / roster) so the model answers from them, capped.
      const snaps = await input.context().catch(() => []);
      const items = snaps
        .flatMap((s) => s.items)
        .slice(0, ASK_ITEMS_MAX)
        .map((i) => ({ source: i.source, text: i.text.slice(0, ASK_ITEM_TEXT_MAX), link: i.link }));
      const r = await rpc<Partial<AskOutput>>("ask", { eventId: input.eventId, question: input.question, items });
      return { answer: typeof r.answer === "string" ? r.answer : "", sources: Array.isArray(r.sources) ? r.sources : [] };
    },
    async chat(input: ChatInput): Promise<ChatOutput> {
      const r = await rpc<Partial<ChatOutput>>("chat", { question: input.question, screen: input.screen });
      return { answer: typeof r.answer === "string" ? r.answer : "" };
    },
  };
}
