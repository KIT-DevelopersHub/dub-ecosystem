// 定例の作成・編集ドロワー。繰り返し (毎週◯曜 何時)・場所・URL。作成時だけ最初の回の番号と日付を決める
// (今のスライドが第16回なら 17 から始められる)。イベントは選ばない: 定例は開いているイベントに属する。
import { useState } from "react";
import { Button, ConfirmDialog, DatePicker, Drawer, Form, FormField, Select, Stack, TextField } from "@dub/ui";
import { teirei } from "@dub/types";
import { useCreateMeeting, useRemoveMeeting, useUpdateMeeting } from "../teireiHooks.ts";
import styles from "../teirei.module.css";

const WEEKDAY_OPTIONS = teirei.WEEKDAY_LABELS.map((l, i) => ({ value: String(i), label: `${l}曜日` }));

const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function MeetingDrawer({ eventId, meeting, onClose, onCreated }: {
  eventId: string;
  meeting: teirei.Meeting | null;
  onClose: () => void;
  onCreated?: () => void;
}): JSX.Element {
  const [title, setTitle] = useState(meeting?.title ?? "全体定例");
  const [weekday, setWeekday] = useState(String(meeting?.weekday ?? 1));
  const [startTime, setStartTime] = useState(meeting?.startTime ?? "20:00");
  const [location, setLocation] = useState(meeting?.location ?? "");
  const [url, setUrl] = useState(meeting?.url ?? "");
  const [firstNumber, setFirstNumber] = useState("1");
  const [firstDate, setFirstDate] = useState<string | null>(() => teirei.nextMeetingDate(today(), 1));
  const [expectedVersion] = useState(meeting?.version ?? 0);
  const [confirming, setConfirming] = useState(false);
  const create = useCreateMeeting(eventId);
  const update = useUpdateMeeting(eventId);
  const remove = useRemoveMeeting(eventId);

  const settings = { title, weekday: Number(weekday), startTime, location, url };
  const parsed = meeting ? teirei.parseMeetingSettings(settings) : teirei.parseCreateMeeting({ ...settings, firstNumber: Number(firstNumber), firstDate });
  const bad = new Set(parsed.ok ? [] : parsed.errors.map((e) => e.field));

  const submit = () => {
    if (!parsed.ok) return;
    if (meeting) update.mutate({ id: meeting.id, body: { ...parsed.value, expectedVersion } as teirei.UpdateMeetingRequest });
    else {
      create.mutate(parsed.value as teirei.CreateMeetingRequest);
      onCreated?.();
    }
    onClose(); // 楽観的に一覧へ反映済み。失敗はトーストと巻き戻しで知らせる。
  };

  return (
    <Drawer testId="fe2-teirei-drawer" open onClose={confirming ? () => undefined : onClose} title={meeting ? `${meeting.title}を編集` : "定例を作成"}>
      <div className={styles.drawerScroll}>
        <Form onSubmit={submit}>
          <Stack gap={5}>
            <FormField label="定例の名前" htmlFor="teirei-title" required>
              <TextField id="teirei-title" value={title} onChange={setTitle} placeholder="例: 全体定例" testId="fe2-teirei-title" invalid={bad.has("title")} />
            </FormField>
            <div className={styles.fieldRow}>
              <FormField label="曜日" htmlFor="teirei-weekday" required>
                <Select id="teirei-weekday" value={weekday} onChange={setWeekday} options={WEEKDAY_OPTIONS} testId="fe2-teirei-weekday" />
              </FormField>
              <FormField label="開始時刻" htmlFor="teirei-time" required {...(bad.has("startTime") ? { error: "HH:MM (例 20:00) で入力してください" } : {})}>
                <TextField id="teirei-time" value={startTime} onChange={setStartTime} placeholder="20:00" testId="fe2-teirei-time" invalid={bad.has("startTime")} />
              </FormField>
            </div>
            <FormField label="場所" htmlFor="teirei-location" help="教室・部屋の名前など。">
              <TextField id="teirei-location" value={location} onChange={setLocation} placeholder="例: Lab2 206" testId="fe2-teirei-location" />
            </FormField>
            <FormField label="オンラインの URL" htmlFor="teirei-url" {...(bad.has("url") ? { error: "https:// から始まる URL を入れてください" } : {})}>
              <TextField id="teirei-url" type="url" value={url} onChange={setUrl} placeholder="https://meet.google.com/..." testId="fe2-teirei-url" invalid={bad.has("url")} />
            </FormField>
            {!meeting && (
              <div className={styles.fieldRow}>
                <FormField label="最初の回の番号" htmlFor="teirei-first-number" required help="途中から使う時は、次の回の番号 (例 17)。">
                  <TextField id="teirei-first-number" type="number" value={firstNumber} onChange={setFirstNumber} testId="fe2-teirei-first-number" invalid={bad.has("firstNumber")} />
                </FormField>
                <FormField label="最初の回の日付" htmlFor="teirei-first-date" required>
                  <DatePicker id="teirei-first-date" value={firstDate} onChange={setFirstDate} testId="fe2-teirei-first-date" invalid={bad.has("firstDate")} />
                </FormField>
              </div>
            )}
            <div className={styles.actions}>
              {meeting && <Button variant="ghost" onClick={() => setConfirming(true)} testId="fe2-teirei-delete">この定例を削除</Button>}
              <Button variant="secondary" onClick={onClose}>キャンセル</Button>
              <Button type="submit" disabled={!parsed.ok} testId="fe2-teirei-save">保存</Button>
            </div>
          </Stack>
        </Form>
      </div>
      <ConfirmDialog
        open={confirming}
        danger
        title="定例を削除しますか"
        message={`${meeting?.title ?? ""}と、そのすべての回 (アジェンダ・出欠・宿題) を削除します。元に戻せません。`}
        confirmLabel="削除"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          if (meeting) remove.mutate(meeting.id);
          setConfirming(false);
          onClose();
        }}
      />
    </Drawer>
  );
}
