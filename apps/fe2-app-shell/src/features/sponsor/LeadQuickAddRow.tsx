// 営業先の表の上の「追加行」。企業名だけで 1 社ずつ足せる (残りは追加後に詳細ドロワーで)。
// 未入力・入れ間違いを防ぐ: 企業名が空なら追加しない / 担当は自分が初期値 / 同じ照合キーの企業は「登録済み」と知らせて選ばせる /
// 次回アクションだけで日付が空なら薄く知らせる (止めない) / 追加後は空に戻して企業名にフォーカスを残す。
import { useId, useState, type FormEvent } from "react";
import { Button, DatePicker, FormField, Select, TextField } from "@dub/ui";
import { sponsor } from "@dub/types";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { EMPTY_LEAD_FORM, fieldsFromForm, type LeadFormValues } from "./LeadDrawer.tsx";
import { useCreateLead } from "./leadHooks.ts";
import { findDuplicateLead, isTooLong, similarLeadNames } from "./leads.ts";
import styles from "./sponsor.module.css";

type Lead = sponsor.SponsorLead;

const TOO_LONG = `${sponsor.CARD_FIELD_MAX}字までです`;
const optional = <T extends string>(values: readonly T[]) => [{ value: "", label: "未設定" }, ...values.map((v) => ({ value: v as string, label: v }))];

export function LeadQuickAddRow({ leads, onOpen }: { leads: readonly Lead[]; onOpen: (id: string) => void }): JSX.Element {
  const create = useCreateLead();
  const auth = useAuth();
  const me = auth.status === "authenticated" ? (auth.me.user.displayName ?? "") : "";
  const initial: LeadFormValues = { ...EMPTY_LEAD_FORM, owner: me };
  const [form, setForm] = useState<LeadFormValues>(initial);
  const [emptyError, setEmptyError] = useState(false);
  const uid = useId().replaceAll(":", "");
  const id = (k: string) => `sponsor-quick-${uid}-${k}`;
  const set = (k: keyof LeadFormValues) => (v: string) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (k === "companyName") setEmptyError(false);
  };

  const name = form.companyName.trim();
  const duplicate = findDuplicateLead(leads, name);
  const similar = duplicate ? [] : similarLeadNames(leads, name);
  const tooLong = { companyName: isTooLong(form.companyName), owner: isTooLong(form.owner), nextAction: isTooLong(form.nextAction) };
  const anyTooLong = Object.values(tooLong).some(Boolean);
  const dateHint = form.nextAction.trim() !== "" && form.nextActionOn === "";
  const focusName = () => document.getElementById(id("companyName"))?.focus();

  const add = () => {
    const submitted = form;
    // 続けて足せるよう先に空へ戻す。保存に失敗したら (トーストは hook 側が出す)、次の入力を始めていなければ入れた中身を戻す。
    create.mutate(fieldsFromForm(submitted), {
      onError: () => {
        setForm((cur) => (cur.companyName.trim() === "" ? submitted : cur));
        setTimeout(focusName, 0);
      },
    });
    setForm(initial);
    setEmptyError(false);
    // 再描画のあとに企業名へ戻す (続けて何社も足せる)。
    setTimeout(focusName, 0);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name === "") {
      setEmptyError(true);
      focusName();
      return;
    }
    if (anyTooLong) return;
    // 登録済みの企業は、下の「開く／それでも追加」で選んでもらう (Enter では足さない)。
    if (duplicate) return;
    add();
  };

  return (
    <form className={styles.quickAdd} onSubmit={submit} noValidate data-testid="fe2-sponsor-lead-quickadd" aria-label="企業を表で追加">
      <div className={styles.quickAddGrid}>
        <FormField
          label="企業名"
          htmlFor={id("companyName")}
          required
          error={emptyError ? "企業名を入れてください" : tooLong.companyName ? TOO_LONG : undefined}
        >
          <TextField id={id("companyName")} testId="fe2-sponsor-quickadd-companyName" value={form.companyName} onChange={set("companyName")} placeholder="企業名を入れて Enter" />
        </FormField>
        <FormField label="ステータス" htmlFor={id("status")}>
          <Select<string>
            id={id("status")}
            testId="fe2-sponsor-quickadd-status"
            value={form.status}
            onChange={set("status")}
            options={sponsor.LEAD_STATUSES.map((s) => ({ value: s as string, label: s }))}
          />
        </FormField>
        <FormField label="優先度" htmlFor={id("priority")}>
          <Select<string> id={id("priority")} testId="fe2-sponsor-quickadd-priority" value={form.priority} onChange={set("priority")} options={optional(sponsor.LEAD_PRIORITIES)} />
        </FormField>
        <FormField label="営業担当" htmlFor={id("owner")} error={tooLong.owner ? TOO_LONG : undefined}>
          <TextField id={id("owner")} testId="fe2-sponsor-quickadd-owner" value={form.owner} onChange={set("owner")} />
        </FormField>
        <FormField label="検討プラン" htmlFor={id("plan")}>
          <Select<string> id={id("plan")} testId="fe2-sponsor-quickadd-plan" value={form.plan} onChange={set("plan")} options={optional(sponsor.LEAD_PLANS)} />
        </FormField>
        <FormField label="次回アクション" htmlFor={id("nextAction")} error={tooLong.nextAction ? TOO_LONG : undefined}>
          <TextField id={id("nextAction")} testId="fe2-sponsor-quickadd-nextAction" value={form.nextAction} onChange={set("nextAction")} />
        </FormField>
        <FormField
          label="次回アクション日"
          htmlFor={id("nextActionOn")}
          help={dateHint ? "日付も入れると期限切れの知らせが出ます" : undefined}
        >
          <DatePicker id={id("nextActionOn")} testId="fe2-sponsor-quickadd-nextActionOn" value={form.nextActionOn || null} onChange={(v) => set("nextActionOn")(v ?? "")} />
        </FormField>
        <div className={styles.quickAddSubmit}>
          <Button type="submit" testId="fe2-sponsor-quickadd-submit" disabled={name === "" || anyTooLong || duplicate !== null}>
            追加
          </Button>
        </div>
      </div>
      {duplicate ? (
        <p className={styles.quickAddNotice} role="status" data-testid="fe2-sponsor-quickadd-duplicate">
          「{duplicate.companyName}」は登録済みです。
          <Button variant="secondary" size="sm" testId="fe2-sponsor-quickadd-open" onClick={() => onOpen(duplicate.id)}>
            開く
          </Button>
          <Button variant="secondary" size="sm" testId="fe2-sponsor-quickadd-force" disabled={anyTooLong} onClick={add}>
            それでも追加
          </Button>
        </p>
      ) : similar.length > 0 ? (
        <p className={styles.quickAddNotice} role="status" data-testid="fe2-sponsor-quickadd-similar">
          近い名前が登録済みです: {similar.join("、")}
        </p>
      ) : null}
    </form>
  );
}
