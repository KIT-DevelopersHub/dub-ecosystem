// The AI side panel's send function is injected. Every screen sends to the one shared
// question API (T-1020, POST /api/v1/ai/ask) with only the screen's NAME ("タスク",
// "イベント", "ホーム") — never an event title or any record. While
// AI_ASSISTANT_AVAILABLE is false nothing here is called.
import type { event } from "@dub/types";
import { AI_ASSISTANT_AVAILABLE } from "@dub/app-ui";
import type { EventApi } from "@dub/fe3-event-action";
import type { AiPanelTarget } from "./aiPanelContext.ts";

export type AiPanelSender = (question: string) => Promise<event.AskAssistantResponse>;

/** The screen name sent with the question. Names only: no ids, no titles. */
export function screenNameOf(target: AiPanelTarget): string {
  if (target.kind === "event") return "イベント";
  if (target.kind === "app") return target.label;
  return "ホーム";
}

export function createAssistantSender(eventApi: EventApi, screen: string): AiPanelSender {
  return (question) => eventApi.askAssistant({ question, screen });
}

/** The sender for the current screen, or undefined while the AI panel is closed / not wired. */
export function pickAiPanelSender(
  target: AiPanelTarget,
  eventApi: EventApi | undefined,
  available: boolean = AI_ASSISTANT_AVAILABLE,
): AiPanelSender | undefined {
  if (!available || !eventApi) return undefined;
  return createAssistantSender(eventApi, screenNameOf(target));
}
