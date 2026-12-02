// 回の記録: 出欠・決まったこと・宿題 (前回の宿題の確認つき)。どれも親の edit() に関数で渡し、画面へ即反映する。
import { useState } from "react";
import { Badge, Button, Checkbox, DatePicker, Form, IconButton, SegmentedControl, Textarea, TextField } from "@dub/ui";
import { teirei } from "@dub/types";
import styles from "../teirei.module.css";

type Content = teirei.SessionContent;
type Edit = (fn: (c: Content) => Content) => void;

const STATUS_OPTIONS = teirei.ATTENDANCE_STATUSES.map((s) => ({ value: s, label: teirei.ATTENDANCE_LABELS[s], testId: `fe2-teirei-att-status-${s}` }));

export function AttendanceEditor({ content, disabled, onChange }: { content: Content; disabled: boolean; onChange: Edit }): JSX.Element {
  const [name, setName] = useState("");
  const add = () => {
    const names = name.split(/[,、\n]/).map((n) => n.trim()).filter(Boolean);
    if (names.length === 0) return;
    onChange((c) => ({ ...c, attendees: [...c.attendees, ...names.map((n) => ({ id: teirei.newLocalId("att"), name: n, status: "unknown" as const }))] }));
    setName("");
  };
  const count = (s: teirei.AttendanceStatus) => content.attendees.filter((a) => a.status === s).length;
  return (
    <div className={styles.tabBody}>
      <p className={styles.note} data-testid="fe2-teirei-att-summary">
        出席 {count("present")} ・ 遅刻 {count("late")} ・ 欠席 {count("absent")} ・ 未確認 {count("unknown")}（全 {content.attendees.length} 人）
      </p>
      <Form onSubmit={add}>
        <div className={styles.addRow}>
          <TextField id="teirei-att-name" value={name} onChange={setName} placeholder="名前 (読点・カンマ区切りでまとめて追加)" disabled={disabled} testId="fe2-teirei-att-name" />
          <Button type="submit" variant="secondary" disabled={disabled || !name.trim()} testId="fe2-teirei-att-add">追加</Button>
        </div>
      </Form>
      {content.attendees.length === 0 ? (
        <p className={styles.note}>まだ誰もいません。名前を追加すると、次の回にも名前だけ引き継がれます。</p>
      ) : (
        <ul className={styles.rows}>
          {content.attendees.map((a) => (
            <li key={a.id} className={styles.attRow} data-testid={`fe2-teirei-att-${a.id}`}>
              <span className={styles.attName}>{a.name}</span>
              <SegmentedControl<teirei.AttendanceStatus>
                size="sm"
                aria-label={`${a.name}の出欠`}
                options={STATUS_OPTIONS.map((o) => ({ ...o, disabled }))}
                value={a.status}
                onChange={(status) => onChange((c) => ({ ...c, attendees: c.attendees.map((x) => (x.id === a.id ? { ...x, status } : x)) }))}
              />
              <IconButton name="x" size="sm" aria-label={`${a.name}を外す`} disabled={disabled} onClick={() => onChange((c) => ({ ...c, attendees: c.attendees.filter((x) => x.id !== a.id) }))} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DecisionsEditor({ content, disabled, onChange }: { content: Content; disabled: boolean; onChange: Edit }): JSX.Element {
  return (
    <div className={styles.tabBody}>
      {content.decisions.length === 0 && <p className={styles.note}>この回で決まったことを書きます。次の回には引き継ぎません。</p>}
      <ol className={styles.rows}>
        {content.decisions.map((d) => (
          <li key={d.id} className={styles.itemRow}>
            <div className={styles.itemFields}>
              <Textarea id={`teirei-dec-${d.id}`} rows={1} autoGrow value={d.text} onChange={(text) => onChange((c) => ({ ...c, decisions: c.decisions.map((x) => (x.id === d.id ? { ...x, text } : x)) }))} placeholder="決まったこと" disabled={disabled} testId={`fe2-teirei-dec-${d.id}`} />
            </div>
            <IconButton name="x" size="sm" aria-label="決まったことを削除" disabled={disabled} onClick={() => onChange((c) => ({ ...c, decisions: c.decisions.filter((x) => x.id !== d.id) }))} />
          </li>
        ))}
      </ol>
      <div>
        <Button variant="secondary" disabled={disabled} onClick={() => onChange((c) => ({ ...c, decisions: [...c.decisions, { id: teirei.newLocalId("dec"), text: "" }] }))} testId="fe2-teirei-dec-add">
          決まったことを追加
        </Button>
      </div>
    </div>
  );
}

function HomeworkRow({ h, disabled, carried, onPatch, onRemove }: {
  h: teirei.Homework;
  disabled: boolean;
  carried: boolean;
  onPatch: (p: Partial<teirei.Homework>) => void;
  onRemove?: () => void;
}): JSX.Element {
  return (
    <li className={styles.hwRow} data-done={h.done || undefined} data-testid={`fe2-teirei-hw-${h.id}`}>
      <Checkbox id={`teirei-hw-${h.id}-done`} checked={h.done} onChange={(done) => onPatch({ done })} label={<span className={styles.srOnly}>{h.text || "宿題"}を終わったことにする</span>} disabled={disabled} testId={`fe2-teirei-hw-done-${h.id}`} />
      <div className={styles.hwFields}>
        {carried ? (
          <p className={styles.hwText}>
            {h.text || "（内容なし）"} {h.fromNumber !== null && <Badge tone="neutral">第{h.fromNumber}回から</Badge>}
          </p>
        ) : (
          <Textarea id={`teirei-hw-${h.id}-text`} rows={1} autoGrow singleLine value={h.text} onChange={(text) => onPatch({ text })} placeholder="宿題" disabled={disabled} testId={`fe2-teirei-hw-text-${h.id}`} />
        )}
        <div className={styles.hwMeta}>
          <TextField id={`teirei-hw-${h.id}-assignee`} value={h.assignee} onChange={(assignee) => onPatch({ assignee })} placeholder="担当 (人・チーム)" disabled={disabled} />
          <DatePicker id={`teirei-hw-${h.id}-due`} value={h.due} onChange={(due) => onPatch({ due })} disabled={disabled} />
        </div>
      </div>
      {onRemove && <IconButton name="x" size="sm" aria-label="宿題を削除" disabled={disabled} onClick={onRemove} />}
    </li>
  );
}

export function HomeworkEditor({ content, disabled, onChange }: { content: Content; disabled: boolean; onChange: Edit }): JSX.Element {
  const patch = (key: "homework" | "carriedHomework", id: string, p: Partial<teirei.Homework>) =>
    onChange((c) => ({ ...c, [key]: c[key].map((h) => (h.id === id ? { ...h, ...p } : h)) }));
  return (
    <div className={styles.tabBody}>
      <h3 className={styles.subHead}>前回の宿題の確認</h3>
      {content.carriedHomework.length === 0 ? (
        <p className={styles.note} data-testid="fe2-teirei-carried-empty">前の回から引き継いだ宿題はありません。</p>
      ) : (
        <ul className={styles.rows} data-testid="fe2-teirei-carried">
          {content.carriedHomework.map((h) => (
            <HomeworkRow key={h.id} h={h} carried disabled={disabled} onPatch={(p) => patch("carriedHomework", h.id, p)} />
          ))}
        </ul>
      )}
      <p className={styles.note}>終わったものにチェックを付けます。チェックの無いものは次の回にも引き継ぎます。</p>
      <h3 className={styles.subHead}>この回の宿題</h3>
      <ul className={styles.rows}>
        {content.homework.map((h) => (
          <HomeworkRow
            key={h.id}
            h={h}
            carried={false}
            disabled={disabled}
            onPatch={(p) => patch("homework", h.id, p)}
            onRemove={() => onChange((c) => ({ ...c, homework: c.homework.filter((x) => x.id !== h.id) }))}
          />
        ))}
      </ul>
      <div>
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => onChange((c) => ({ ...c, homework: [...c.homework, { id: teirei.newLocalId("hw"), text: "", assignee: "", due: null, done: false, fromNumber: null }] }))}
          testId="fe2-teirei-hw-add"
        >
          宿題を追加
        </Button>
      </div>
    </div>
  );
}
