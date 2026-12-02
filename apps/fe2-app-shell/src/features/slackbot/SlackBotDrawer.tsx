// ボットの作成・編集ドロワー。名前・投稿先チャンネル・紐付けるイベント・定型メッセージを 1 回で保存する。
import { useState } from "react";
import { Button, ConfirmDialog, Drawer, Form, FormField, SearchableSelect, Select, Stack, TextField, Textarea } from "@dub/ui";
import { slackBot, type event } from "@dub/types";
import { useCreateSlackBot, useRemoveSlackBot, useSlackChannels, useUpdateSlackBot } from "./slackBotHooks.ts";
import styles from "./slackBot.module.css";

const NO_EVENT = "__none";

export function SlackBotDrawer({ bot, configured, events, eventsLoading, onClose }: {
  bot: slackBot.SlackBot | null;
  configured: boolean;
  events: event.EventSummary[];
  eventsLoading: boolean;
  onClose: () => void;
}): JSX.Element {
  const [name, setName] = useState(bot?.name ?? "");
  const [channelId, setChannelId] = useState(bot?.channelId ?? "");
  const [channelName, setChannelName] = useState(bot?.channelName ?? "");
  const [eventId, setEventId] = useState(bot?.eventId ?? NO_EVENT);
  const [message, setMessage] = useState(bot?.message ?? "");
  // 下書きと同じ時点の version。編集中の再取得で進めると、他の人の更新を黙って上書きする。
  const [expectedVersion] = useState(bot?.version ?? 0);
  const [confirming, setConfirming] = useState(false);
  const channels = useSlackChannels(configured);
  const create = useCreateSlackBot();
  const update = useUpdateSlackBot();
  const remove = useRemoveSlackBot();

  const settings = { name, channelId, channelName, eventId: eventId === NO_EVENT ? null : eventId, message };
  const parsed = slackBot.parseSlackBotInput(settings);
  const tooLong = message.trim().length > slackBot.SLACK_BOT_MESSAGE_MAX;
  // チャンネル一覧が読めない (未設定・権限不足) 時は ID を直接入れる。
  const manualChannel = !configured || channels.isError;

  const channelOptions = (channels.data?.items ?? []).map((c) => ({
    value: c.id,
    label: `#${c.name}`,
    description: c.isPrivate ? (c.isMember ? "非公開" : "非公開・ボット未参加") : c.isMember ? "公開" : "公開・送信時に自動で参加",
  }));
  // 保存済みのチャンネルが一覧に無くても選択表示を保つ。
  if (bot && !channelOptions.some((o) => o.value === bot.channelId)) channelOptions.unshift({ value: bot.channelId, label: `#${bot.channelName}`, description: "" });
  const eventOptions = [{ value: NO_EVENT, label: "紐付けない" }, ...events.map((e) => ({ value: e.id, label: e.title }))];

  const submit = () => {
    if (!parsed.ok) return;
    if (bot) update.mutate({ id: bot.id, body: { ...parsed.value, expectedVersion } });
    else create.mutate(parsed.value);
    onClose(); // 楽観的に一覧へ反映済み。失敗はトーストと巻き戻しで知らせる。
  };

  return (
    <Drawer testId="fe2-slackbot-drawer" open onClose={confirming ? () => undefined : onClose} title={bot ? `${bot.name}を編集` : "ボットを作成"}>
      <div className={styles.drawerScroll}>
        <Form onSubmit={submit}>
          <Stack gap={5}>
            <FormField label="ボットの名前" htmlFor="slackbot-name" required help="Slack の投稿者名にも使います（Slack アプリに chat:write.customize がある時）。">
              <TextField id="slackbot-name" value={name} onChange={setName} placeholder="例: 新歓告知ボット" testId="fe2-slackbot-name" />
            </FormField>
            {manualChannel ? (
              <FormField label="投稿先のチャンネル ID" htmlFor="slackbot-channel-id" required help="Slack のチャンネル詳細の一番下にある C… / G… の ID。">
                <TextField
                  id="slackbot-channel-id"
                  value={channelId}
                  onChange={(v) => {
                    setChannelId(v.trim());
                    if (!channelName || channelName === channelId) setChannelName(v.trim());
                  }}
                  placeholder="C0123456789"
                  testId="fe2-slackbot-channel-id"
                />
              </FormField>
            ) : (
              <FormField label="投稿先のチャンネル" htmlFor="slackbot-channel" required help="非公開チャンネルは、先に Slack でボットを招待すると選べます。">
                <SearchableSelect
                  id="slackbot-channel"
                  value={channelId || null}
                  onChange={(id) => {
                    setChannelId(id);
                    setChannelName(channels.data?.items.find((c) => c.id === id)?.name ?? id);
                  }}
                  options={channelOptions}
                  loading={channels.isPending}
                  placeholder="チャンネルを選ぶ"
                  searchPlaceholder="チャンネル名で探す"
                  emptyText="見つかりません"
                  testId="fe2-slackbot-channel"
                />
              </FormField>
            )}
            <FormField label="紐付けるイベント" htmlFor="slackbot-event" help="本文の {イベント名} がイベントの名前に置き換わります。">
              <Select id="slackbot-event" value={eventId} onChange={setEventId} options={eventOptions} disabled={eventsLoading} testId="fe2-slackbot-event" />
            </FormField>
            <FormField
              label="定型メッセージ"
              htmlFor="slackbot-message"
              required
              {...(tooLong ? { error: `${slackBot.SLACK_BOT_MESSAGE_MAX} 文字までです` } : {})}
            >
              <Textarea id="slackbot-message" value={message} onChange={setMessage} rows={6} autoGrow invalid={tooLong} placeholder="例: {イベント名} の参加者を募集しています！" testId="fe2-slackbot-message" />
            </FormField>
            <div className={styles.actions}>
              {bot && <Button variant="ghost" onClick={() => setConfirming(true)} testId="fe2-slackbot-delete">このボットを削除</Button>}
              <Button variant="secondary" onClick={onClose}>キャンセル</Button>
              <Button type="submit" disabled={!parsed.ok} testId="fe2-slackbot-save">保存</Button>
            </div>
          </Stack>
        </Form>
      </div>
      <ConfirmDialog
        open={confirming}
        title="ボットを削除しますか"
        message={`${bot?.name ?? ""}を削除します。Slack に送ったメッセージは消えません。`}
        confirmLabel="削除"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          if (bot) remove.mutate(bot.id);
          setConfirming(false);
          onClose();
        }}
      />
    </Drawer>
  );
}
