import { useEffect, useState } from "react";
import type { common } from "@dub/types";
import { Modal, Button, TextField, Select } from "@dub/ui";
import { isoFromDateInput } from "../domain/task-form";
import { DateField } from "./DateField";
import styles from "../styles/app.module.css";

export interface MilestoneDraft {
  title: string;
  date: common.ISODateTime;
  taskId: common.TaskId | null;
}

export interface MilestoneCreateModalProps {
  open: boolean;
  onClose: () => void;
  /** tasks the milestone can be linked to (click-through target). */
  taskOptions: readonly { id: common.TaskId; title: string }[];
  onCreate: (draft: MilestoneDraft) => Promise<void>;
  /** date-input value (YYYY-MM-DD) preset when opened from a timeline click. */
  initialDate?: string | null;
}

/**
 * Compact create dialog for a timeline milestone (deadline / phase gate). Title +
 * date are required; an optional linked task makes the diamond click through to that
 * task. Mirrors TaskCreateModal's shell so the two dialogs read as one system.
 */
export function MilestoneCreateModal({ open, onClose, taskOptions, onCreate, initialDate }: MilestoneCreateModalProps) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<common.TaskId | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDate(initialDate ?? null);
    }
  }, [open, initialDate]);

  const reset = () => {
    setTitle("");
    setDate(null);
    setTaskId(null);
  };

  const close = () => {
    if (saving) return;
    reset();
    onClose();
  };

  const iso = isoFromDateInput(date);
  const canSubmit = !!title.trim() && !!iso;

  const submit = async () => {
    if (!canSubmit || saving || !iso) return;
    setSaving(true);
    try {
      await onCreate({ title: title.trim(), date: iso, taskId });
      reset();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="マイルストーンを追加"
      testId="fe4-milestone-modal"
      footer={
        <div className={styles.modalFooter}>
          <Button variant="ghost" onClick={close} testId="fe4-milestone-cancel">
            キャンセル
          </Button>
          <Button onClick={submit} loading={saving} disabled={!canSubmit} testId="fe4-milestone-submit">
            追加する
          </Button>
        </div>
      }
    >
      <div className={styles.formGrid}>
        <div className={styles.formFieldFull}>
          <label className={styles.formLabel} htmlFor="fe4-milestone-title">
            名称<span className={styles.req}>*</span>
          </label>
          <TextField
            id="fe4-milestone-title"
            value={title}
            onChange={setTitle}
            placeholder="例: 会場確定 / チケット販売開始"
            testId="fe4-milestone-title"
          />
        </div>

        <div className={styles.formField}>
          <label className={styles.formLabel} htmlFor="fe4-milestone-date">
            日付<span className={styles.req}>*</span>
          </label>
          <DateField id="fe4-milestone-date" value={date} onChange={setDate} testId="fe4-milestone-date" />
        </div>

        {taskOptions.length > 0 && (
          <div className={styles.formField}>
            <label className={styles.formLabel} htmlFor="fe4-milestone-task">
              関連タスク（任意）
            </label>
            <Select
              id="fe4-milestone-task"
              value={taskId ?? ""}
              onChange={(v) => setTaskId(v ? (v as common.TaskId) : null)}
              options={[{ value: "", label: "なし" }, ...taskOptions.map((t) => ({ value: t.id, label: t.title }))]}
              testId="fe4-milestone-task"
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
