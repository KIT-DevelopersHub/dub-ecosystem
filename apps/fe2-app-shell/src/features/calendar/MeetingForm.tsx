// The one ミーティング form (作成 > ミーティング and ミーティングを編集): the former
// 「ミーティングを設定」 dialog's body, field for field (labels, order, help texts, defaults).
// It registers a real meeting (Google Calendar + Meet + invites) through toMeetingRequest.
// Rendered inside a @dub/ui Modal portal, so only global @dub/tokens variables are used for colors.
import { useMemo, useState, type ReactNode } from "react";
import { Button, Checkbox, DatePicker, FormField, Icon, Select, TextField, Textarea } from "@dub/ui";
import { ChipSelect, type ChipSelectOption } from "@dub/app-ui";
import { meeting as meetingValues, type meeting } from "@dub/types";
import {
  targetFromValue,
  targetValue,
  DURATION_OPTIONS,
  TIME_OPTIONS,
  emptyMeetingForm,
  toMeetingRequest,
  validateMeetingForm,
  type MeetingFormErrors,
  type MeetingFormValues,
} from "./meeting-form";
import { recurrenceLabel } from "./meeting-occurrences";
import styles from "./calendar.module.css";

const RECURRENCES = ["none", "weekly", "biweekly", "monthly_weekday"] as const;

const hintStyle = {
  margin: 0,
  padding: "var(--dub-space-3) var(--dub-space-4)",
  borderRadius: "var(--dub-radius-md)",
  background: "var(--dub-color-info-50, #eff8ff)",
  color: "var(--dub-color-text-secondary)",
  fontSize: "var(--dub-font-size-sm)",
  lineHeight: 1.6,
} as const;

function durationLabel(min: number): string {
  if (min < 60) return `${min}分`;
  return min % 60 === 0 ? `${min / 60}時間` : `${Math.floor(min / 60)}時間${min % 60}分`;
}

/** Chip / option for each target: 全体 and roles as groups (brand chip, people icon), members
 *  as single people (neutral chip, person icon). */
function targetOptions(targets: readonly meeting.MeetingTarget[], people: readonly meeting.MeetingPersonOption[]): ChipSelectOption[] {
  return [
    ...targets.map((t) => ({
      value: targetValue(t.id === "all" ? { kind: "all", id: t.id } : { kind: "role", id: t.id }),
      label: t.name,
      description: t.id === "all" ? `アクティブなメンバー全員・${t.memberCount}人` : `ロール・${t.memberCount}人`,
      icon: <Icon name="users" size="sm" />,
      tone: "brand" as const,
      kind: t.id === "all" ? "全体" : "ロール",
    })),
    ...people.map((p) => ({
      value: targetValue({ kind: "person", id: p.id }),
      label: p.name,
      description: "メンバー",
      icon: <Icon name="user" size="sm" />,
      tone: "neutral" as const,
      kind: "メンバー",
    })),
  ];
}

/** 自分のミーティング (meetings_own): 自分を含めて何人まで (drive-share-service の OWN_MAX_PEOPLE と同じ)。 */
export const OWN_MAX_PEOPLE = 10;

export function MeetingForm({
  form,
  onChange,
  editing,
  targets,
  people = [],
  targetsLoading = false,
  accountEmail,
  kindSwitch,
  notice,
  blocked = false,
  saving = false,
  limited = false,
  currentUserId,
  onSubmit,
  onCancel,
}: {
  form: MeetingFormValues;
  onChange: (f: MeetingFormValues) => void;
  /** null = create. */
  editing: meeting.Meeting | null;
  targets: readonly meeting.MeetingTarget[];
  /** Members that can be added one by one. */
  people?: readonly meeting.MeetingPersonOption[];
  /** The targets / people are still loading (the field shows skeleton rows). */
  targetsLoading?: boolean;
  accountEmail: string | null;
  /** The 作成 dialog's 種類 switch (absent when editing). */
  kindSwitch?: ReactNode;
  /** Why 登録 is unavailable (shared account not connected / no calendar access). */
  notice?: ReactNode;
  /** The shared account is not ready: the form shows, 登録 stays disabled (the former button was). */
  blocked?: boolean;
  /** A meeting is still being registered: no second one meanwhile. */
  saving?: boolean;
  /** meetings_own without meetings_edit: メンバー個人だけを対象にでき（自分を含め OWN_MAX_PEOPLE 人まで）、出席は取れない。 */
  limited?: boolean;
  /** The caller (always one of a limited meeting's people: the server adds them if left out). */
  currentUserId?: string | null;
  onSubmit: (body: meeting.CreateMeetingRequest) => void;
  onCancel: () => void;
}): JSX.Element {
  const tid = "calendar-meeting-form";
  const [errors, setErrors] = useState<MeetingFormErrors>({});

  const options = useMemo(() => targetOptions(limited ? [] : targets, people), [limited, targets, people]);
  // A target the list no longer has (deleted role / gone member) keeps its name from the meeting.
  const fallbackOption = useMemo(() => {
    const known = new Map((editing ? meetingValues.targetsOfMeeting(editing) : []).map((t) => [targetValue(t), t]));
    return (v: string): ChipSelectOption => {
      const t = known.get(v);
      const person = v.startsWith("person:");
      return { value: v, label: t?.name ?? (person ? "（無効なメンバー）" : "（削除されたロール）"), tone: person ? "neutral" : "brand", icon: <Icon name={person ? "user" : "users"} size="sm" /> };
    };
  }, [editing]);

  const set = <K extends keyof MeetingFormValues>(k: K, v: MeetingFormValues[K]) => {
    onChange({ ...form, [k]: v });
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };

  const submit = () => {
    if (saving || blocked) return;
    const e = validateMeetingForm(form);
    if (limited && !e.targets) {
      const people = new Set([...form.targets.map((t) => t.id), ...(currentUserId ? [currentUserId] : [])]);
      if (people.size > OWN_MAX_PEOPLE) e.targets = `招待できるのは自分を含めて${OWN_MAX_PEOPLE}人までです`;
    }
    setErrors(e);
    if (Object.values(e).some(Boolean)) return;
    onSubmit(toMeetingRequest(form));
  };

  const anchor = form.date || emptyMeetingForm().date;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--dub-space-5)" }} data-testid={tid}>
      {kindSwitch}
      {notice}
      <p style={hintStyle} data-testid={`${tid}-hint`}>
        {limited
          ? `共有アカウント（${accountEmail ?? "未接続"}）が Google カレンダーに予定と Meet を作り、対象に選んだメンバーに Google カレンダーの招待を送ります。`
          : `共有アカウント（${accountEmail ?? "未接続"}）で Google カレンダーに登録し、Meet を発行して対象のメンバーを招待します。メンバーが増減すると招待も自動で追従します。`}
      </p>

      <FormField label="タイトル" htmlFor={`${tid}-title`} required error={errors.title}>
        <TextField id={`${tid}-title`} value={form.title} onChange={(v) => set("title", v)} placeholder="例: 全体定例" testId={`${tid}-title`} />
      </FormField>

      <FormField
        label="対象"
        htmlFor={`${tid}-target`}
        required
        error={errors.targets}
        help={
          limited
            ? `メンバーの名前を入力して追加します（自分を含めて${OWN_MAX_PEOPLE}人まで）。選んだ人にだけ招待が届きます`
            : "全体・ロール・メンバーを入力して追加できます（複数可）。どれかに含まれる人を全員招待します"
        }
      >
        <ChipSelect
          id={`${tid}-target`}
          testId={`${tid}-target`}
          aria-label="対象を追加"
          value={form.targets.map(targetValue)}
          onChange={(vs) => set("targets", vs.map(targetFromValue).filter((t): t is meeting.MeetingTargetRef => t !== null))}
          options={options}
          fallbackOption={fallbackOption}
          loading={targetsLoading}
          invalid={!!errors.targets}
          placeholder={limited ? "メンバーの名前を入力" : "ロールやメンバーの名前を入力"}
        />
      </FormField>

      <div className={styles.meetingFormRow}>
        <div className={styles.meetingDateField}>
          <FormField label="日付" htmlFor={`${tid}-date`} required error={errors.date}>
            <DatePicker id={`${tid}-date`} value={form.date || null} onChange={(v) => set("date", v ?? "")} testId={`${tid}-date`} />
          </FormField>
        </div>
        <FormField label="開始時刻" htmlFor={`${tid}-time`} required error={errors.time}>
          <Select id={`${tid}-time`} value={form.time || null} onChange={(v) => set("time", v)} options={TIME_OPTIONS.map((t) => ({ value: t, label: t }))} testId={`${tid}-time`} />
        </FormField>
        <FormField label="所要時間" htmlFor={`${tid}-duration`} required error={errors.durationMinutes}>
          <Select
            id={`${tid}-duration`}
            value={String(form.durationMinutes)}
            onChange={(v) => set("durationMinutes", Number(v))}
            options={DURATION_OPTIONS.map((d) => ({ value: String(d), label: durationLabel(d) }))}
            testId={`${tid}-duration`}
          />
        </FormField>
      </div>

      <div className={styles.meetingFormRow}>
        <FormField label="繰り返し" htmlFor={`${tid}-recurrence`} error={errors.recurrence}>
          <Select<meeting.MeetingRecurrence>
            id={`${tid}-recurrence`}
            value={form.recurrence}
            onChange={(v) => set("recurrence", v)}
            options={RECURRENCES.map((r) => ({ value: r, label: recurrenceLabel(r, anchor) }))}
            testId={`${tid}-recurrence`}
          />
        </FormField>
        {form.recurrence !== "none" ? (
          <div className={styles.meetingDateField}>
            <FormField label="終了日（任意）" htmlFor={`${tid}-until`} error={errors.until} help="空欄なら終了しません">
              <DatePicker id={`${tid}-until`} value={form.until || null} min={form.date || undefined} onChange={(v) => set("until", v ?? "")} testId={`${tid}-until`} />
            </FormField>
          </div>
        ) : null}
      </div>

      <FormField label="メモ" htmlFor={`${tid}-description`} help="Google カレンダーの予定の説明欄に入ります">
        <Textarea id={`${tid}-description`} value={form.description} onChange={(v) => set("description", v)} rows={3} testId={`${tid}-description`} />
      </FormField>

      {limited ? null : (
      <FormField
        label="出席"
        htmlFor={`${tid}-track`}
        help="オンにすると、Dub（ダッシュボードの「定例に参加」）から Meet に入った人を出席として記録します。出席は 人事 → 出席 で確認できます。"
      >
        <Checkbox
          id={`${tid}-track`}
          testId={`${tid}-track`}
          checked={form.trackAttendance}
          label={form.targets.some((t) => t.kind === "all") ? "全体定例として出席を取る" : "チーム定例として出席を取る"}
          onChange={(v) => set("trackAttendance", v)}
        />
      </FormField>
      )}

      <div className={styles.formFooter}>
        <Button variant="ghost" onClick={onCancel} testId={`${tid}-cancel`}>
          キャンセル
        </Button>
        <Button variant="primary" onClick={submit} disabled={saving || blocked} loading={saving} testId={`${tid}-submit`}>
          {editing ? "保存" : "登録"}
        </Button>
      </div>
    </div>
  );
}
