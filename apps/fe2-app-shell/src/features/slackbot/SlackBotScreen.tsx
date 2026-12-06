// Slack bot: イベントの中のアプリ。ヘッダーで選んでいるイベントのボット (決まったチャンネルに送る定型メッセージ) を
// 一覧し、作成・編集はドロワー、「今送る」で Slack に投稿する。トークンは chat-service の secret にだけあり、画面には出さない。
import { useState } from "react";
import { Badge, Button, EmptyState, ErrorState, IconButton, PageHeader, SkeletonCard, Stack } from "@dub/ui";
import type { slackBot } from "@dub/types";
import { useCurrentEventId } from "@dub/fe3-event-action";
import { useAppCapability } from "../../auth/AuthProvider.tsx";
import { useEventTitle } from "../../lib/eventTarget.tsx";
import { isTempBot, useSendSlackBot, useSlackBots } from "./slackBotHooks.ts";
import { SlackBotDrawer } from "./SlackBotDrawer.tsx";
import styles from "./slackBot.module.css";

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function BotCard({ bot, canEdit, configured, onEdit }: {
  bot: slackBot.SlackBot;
  canEdit: boolean;
  configured: boolean;
  onEdit: () => void;
}): JSX.Element {
  const send = useSendSlackBot(bot.eventId);
  const pending = isTempBot(bot);
  return (
    <section className={styles.card} data-testid={`fe2-slackbot-card-${bot.id}`} aria-label={bot.name}>
      <header className={styles.cardHead}>
        <h2 className={styles.name}>{bot.name}</h2>
        {canEdit && <IconButton name="edit" size="sm" aria-label={`${bot.name}を編集`} onClick={onEdit} disabled={pending} testId={`fe2-slackbot-edit-${bot.id}`} />}
      </header>
      <dl className={styles.meta}>
        <dt>投稿先</dt>
        <dd>#{bot.channelName}</dd>
      </dl>
      <p className={styles.message}>{bot.message}</p>
      <footer className={styles.cardFoot}>
        <span className={styles.status} data-testid={`fe2-slackbot-status-${bot.id}`}>
          {bot.lastSendError ? (
            <Badge tone="danger">送信失敗: {bot.lastSendError.message}</Badge>
          ) : bot.lastSentAt ? (
            <>最後に送った日時 {formatTime(bot.lastSentAt)}</>
          ) : (
            "まだ送っていません"
          )}
        </span>
        <Button
          size="sm"
          onClick={() => send.mutate(bot.id)}
          loading={send.isPending}
          disabled={!canEdit || !configured || pending}
          testId={`fe2-slackbot-send-${bot.id}`}
        >
          今送る
        </Button>
      </footer>
    </section>
  );
}

export function SlackBotScreen(): JSX.Element {
  const { canEdit, readOnly } = useAppCapability("slackbot");
  const eventId = useCurrentEventId();
  const eventTitle = useEventTitle(eventId);
  const list = useSlackBots(eventId);
  const [editing, setEditing] = useState<slackBot.SlackBot | "new" | null>(null);
  const configured = list.data?.configured ?? true;

  return (
    <div className={styles.page}>
      <Stack gap={6} testId="fe2-slackbot-screen">
        <PageHeader
          testId="fe2-slackbot-header"
          title="Slack bot"
          description={`${eventTitle ? `${eventTitle} の` : "このイベントの"}ボットです。Dub の Slack ボットで、決まったチャンネルに定型メッセージを送ります。本文の {イベント名} はイベントの名前に置き換わります。`}
          actions={<Button onClick={() => setEditing("new")} disabled={!canEdit || eventId === null} testId="fe2-slackbot-create">ボットを作成</Button>}
        />
        {readOnly && <p className={styles.note}>閲覧のみの権限です。作成・編集・送信はできません。</p>}
        {eventId !== null && !configured && (
          <p className={styles.warning} role="status" data-testid="fe2-slackbot-not-configured">
            Slack 連携がまだ設定されていないため送信できません。管理者に SLACK_BOT_TOKEN の設定を依頼してください。
          </p>
        )}
        {eventId === null ? (
          <EmptyState testId="fe2-slackbot-no-event" title="イベントを選んでください" description="Slack bot はイベントの中のアプリです。上の「イベントを選択」でイベントを選ぶと、そのイベントのボットが表示されます。" icon="calendar" />
        ) : list.isPending ? (
          <div className={styles.grid} data-testid="fe2-slackbot-skeleton">
            {[0, 1, 2].map((i) => <SkeletonCard key={i} lines={3} />)}
          </div>
        ) : list.isError ? (
          <ErrorState testId="fe2-slackbot-error" error={{ code: "INTERNAL", message: "ボットを読み込めませんでした。" }} onRetry={() => void list.refetch()} />
        ) : list.data.items.length === 0 ? (
          <EmptyState title="ボットがありません" description="「ボットを作成」から、投稿先と定型メッセージを決めて作ります。" icon="megaphone" />
        ) : (
          <div className={styles.grid}>
            {list.data.items.map((b) => (
              <BotCard key={b.id} bot={b} canEdit={canEdit} configured={configured} onEdit={() => setEditing(b)} />
            ))}
          </div>
        )}
      </Stack>
      {editing && eventId !== null && (
        <SlackBotDrawer
          key={editing === "new" ? "new" : editing.id}
          eventId={eventId}
          bot={editing === "new" ? null : editing}
          configured={configured}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
