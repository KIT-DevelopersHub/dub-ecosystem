// Wires the @dub/app-ui AiSidePanel into the shell: resolves what the viewer is looking at
// (aiPanelContext), shows the event's 「AI のまとめ」 (FE3) when an event is in focus, and
// injects the send function (aiChatSender — undefined while the AI chat is closed).
import { useMemo, useState, type ReactNode } from "react";
import { Icon, useMediaQuery, NARROW_VIEWPORT_QUERY } from "@dub/ui";
import {
  AI_ASSISTANT_AVAILABLE,
  AI_SERVER_STOPPED_MESSAGE,
  AI_UNAVAILABLE_MESSAGE,
  AiSidePanel,
  type AiPanelContext,
} from "@dub/app-ui";
import type { event } from "@dub/types";
import {
  EventAiDigestSummary,
  EventApiProvider,
  NavigationProvider as EventNavigationProvider,
  useCurrentEventId,
  useEventDetailQuery,
  type EventApi,
} from "@dub/fe3-event-action";
import type { NavEntry } from "../../modules/types.tsx";
import { pickAiPanelSender, type AiPanelSender } from "./aiChatSender.ts";
import { resolveAiPanelTarget, type AiPanelTarget } from "./aiPanelContext.ts";
import styles from "./AiPanelHost.module.css";

export interface AiPanelHostProps {
  pathname: string;
  navEntries: NavEntry[];
  onClose: () => void;
  onNavigate?: (path: string) => void;
  eventApi?: EventApi;
  /** Test seam: override the sender (else chosen from AI_ASSISTANT_AVAILABLE + context). */
  sender?: AiPanelSender;
}

interface Exchange {
  question: string;
  answer: string;
  stopped: boolean;
}

/** What the panel shows for one reply. Stopped wording is the owner's (M-9 / T-1021). */
export function answerText(res: event.AskAssistantResponse | null): { text: string; stopped: boolean } {
  if (res?.status === "answered" && res.answer) return { text: res.answer, stopped: false };
  if (res?.status === "disabled") return { text: AI_UNAVAILABLE_MESSAGE, stopped: true };
  return { text: AI_SERVER_STOPPED_MESSAGE, stopped: true };
}

function EventTitle({ eventId, children }: { eventId: string; children: (ctx: AiPanelContext) => ReactNode }) {
  const q = useEventDetailQuery(eventId);
  return <>{children({ label: "イベント", title: q.data?.title ?? null, loading: q.isLoading })}</>;
}

export function AiPanelHost({ pathname, navEntries, onClose, onNavigate, eventApi, sender }: AiPanelHostProps): JSX.Element {
  const selectedEventId = useCurrentEventId();
  const target: AiPanelTarget = resolveAiPanelTarget(pathname, navEntries, selectedEventId);
  const narrow = useMediaQuery(NARROW_VIEWPORT_QUERY);
  const send = sender ?? pickAiPanelSender(target, eventApi);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [sending, setSending] = useState(false);

  // FE3's source links navigate through its own contract; on a phone the sheet covers the
  // page, so close it when a link takes the viewer somewhere.
  const navigation = useMemo(
    () => ({
      navigate: (to: string) => {
        onNavigate?.(to);
        if (narrow) onClose();
      },
      params: {},
      search: "",
      setSearch: () => {},
    }),
    [onNavigate, narrow, onClose],
  );

  const onSend = send
    ? async (question: string) => {
        setSending(true);
        try {
          let res: event.AskAssistantResponse | null = null;
          try {
            res = await send(question);
          } catch {
            res = null; // network / 5xx: the same as a stopped server for the member
          }
          const { text, stopped } = answerText(res);
          setExchanges((xs) => [...xs, { question, answer: text, stopped }]);
        } finally {
          setSending(false);
        }
      }
    : undefined;

  const panel = (context: AiPanelContext | null, body: ReactNode) => (
    <AiSidePanel
      onClose={onClose}
      context={context}
      chatAvailable={(AI_ASSISTANT_AVAILABLE && send !== undefined) || sender !== undefined}
      unavailableMessage={AI_UNAVAILABLE_MESSAGE}
      {...(onSend ? { onSend } : {})}
      sending={sending}
      placeholder="AI に質問する"
      testId="fe2-ai-panel"
    >
      {body}
      {exchanges.length > 0 ? (
        <ol className={styles.exchanges} data-testid="fe2-ai-panel-answers">
          {exchanges.map((x, i) => (
            <li key={i} className={styles.exchange}>
              <p className={styles.question}>{x.question}</p>
              <p className={styles.answer} data-stopped={x.stopped ? "true" : undefined}>
                {x.answer}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
    </AiSidePanel>
  );

  if (target.kind === "event" && eventApi) {
    return (
      <EventApiProvider api={eventApi}>
        <EventNavigationProvider value={navigation}>
          <EventTitle eventId={target.eventId}>
            {(ctx) => panel(ctx, <EventAiDigestSummary eventId={target.eventId} idPrefix="fe2-ai-panel-digest" />)}
          </EventTitle>
        </EventNavigationProvider>
      </EventApiProvider>
    );
  }

  const context: AiPanelContext =
    target.kind === "app" ? { label: "アプリ", title: target.label } : { label: "ホーム", title: null };
  return panel(
    context,
    <p className={styles.hint} data-testid="fe2-ai-panel-hint">
      <Icon name="info" />
      <span>イベントを選ぶと、そのイベントの「AI のまとめ」がここに出ます。</span>
    </p>,
  );
}
