// ADR の下書きを作るドロワー。題名だけ必須。決定・理由は後から書き足せる（PR2 後半で編集・提出）。
import { useState } from "react";
import { Button, Drawer, Form, FormField, Stack, TextField, Textarea } from "@dub/ui";
import { ApiError, toDisplayableError } from "../../lib/api-client.tsx";
import { useCreateAdr } from "./adrHooks.ts";
import { ADR_TITLE_MAX } from "./adrTypes.ts";

export function AdrCreateDrawer({ eventId, onClose }: { eventId: string; onClose: () => void }): JSX.Element {
  const [title, setTitle] = useState("");
  const [decision, setDecision] = useState("");
  const [reason, setReason] = useState("");
  const create = useCreateAdr(eventId);

  const trimmed = title.trim();
  const valid = trimmed.length > 0 && trimmed.length <= ADR_TITLE_MAX;
  const submit = () => {
    if (!valid || create.isPending) return;
    create.mutate(
      { title: trimmed, ...(decision.trim() ? { decision: decision.trim() } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) },
      { onSuccess: onClose },
    );
  };
  const errorMessage = create.isError
    ? ApiError.isApiError(create.error) ? toDisplayableError(create.error).message : "作成できませんでした。もう一度お試しください。"
    : null;

  return (
    <Drawer testId="fe2-adr-create-drawer" open onClose={onClose} title="決定記録を作る">
      <Form onSubmit={submit}>
        <Stack gap={5}>
          <FormField label="題名" htmlFor="adr-title" required help={`${ADR_TITLE_MAX} 字まで`}>
            <TextField id="adr-title" value={title} onChange={setTitle} placeholder="例: 会場を A 館にする" testId="fe2-adr-create-title" />
          </FormField>
          <FormField label="決めたこと" htmlFor="adr-decision">
            <Textarea id="adr-decision" value={decision} onChange={setDecision} rows={3} testId="fe2-adr-create-decision" />
          </FormField>
          <FormField label="理由" htmlFor="adr-reason">
            <Textarea id="adr-reason" value={reason} onChange={setReason} rows={3} testId="fe2-adr-create-reason" />
          </FormField>
          {errorMessage && <p role="alert" data-testid="fe2-adr-create-error">{errorMessage}</p>}
          <Stack gap={3}>
            <Button type="submit" variant="primary" disabled={!valid} loading={create.isPending} testId="fe2-adr-create-submit">下書きを作る</Button>
            <Button variant="ghost" onClick={onClose} testId="fe2-adr-create-cancel">やめる</Button>
          </Stack>
        </Stack>
      </Form>
    </Drawer>
  );
}
