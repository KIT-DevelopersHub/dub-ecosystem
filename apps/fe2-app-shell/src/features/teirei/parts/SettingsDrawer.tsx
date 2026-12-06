// 定例ごとの作り方の設定: 議事録・資料のテンプレートと、作ったファイルの置き場フォルダ (どれも Drive の URL)。
// 共有は置き場フォルダの共有を受け継ぐので、フォルダは Drive共有 で参加者のロールに共有しておく。
import { useState } from "react";
import { Button, Drawer, Form, FormField, Stack, TextField } from "@dub/ui";
import { teirei } from "@dub/types";
import { useSaveSettings } from "../teireiHooks.ts";
import styles from "../teirei.module.css";

const asUrl = (kind: teirei.DocKind | "folder", id: string | null): string =>
  !id ? "" : kind === "folder" ? teirei.folderUrl(id) : teirei.openUrl(kind, id);

export function SettingsDrawer({ meeting, onClose }: { meeting: teirei.TeireiMeeting; onClose: () => void }): JSX.Element {
  const [minutes, setMinutes] = useState(asUrl("minutes", meeting.settings.minutesTemplateId));
  const [slides, setSlides] = useState(asUrl("slides", meeting.settings.slidesTemplateId));
  const [folder, setFolder] = useState(asUrl("folder", meeting.settings.folderId));
  const save = useSaveSettings();
  const bad = (v: string) => v.trim() !== "" && teirei.parseDriveFileId(v) === null;
  const invalid = bad(minutes) || bad(slides) || bad(folder);

  return (
    <Drawer testId="fe2-teirei-settings" open onClose={onClose} title={`${meeting.title}の設定`}>
      <div className={styles.drawerScroll}>
        <Form
          onSubmit={() => {
            if (invalid) return;
            save.mutate({ meetingId: meeting.id, body: { minutesTemplate: minutes, slidesTemplate: slides, folder } });
            onClose();
          }}
        >
          <Stack gap={5}>
            <FormField label="議事録のテンプレート（Google ドキュメント）" htmlFor="teirei-tpl-minutes" {...(bad(minutes) ? { error: "Drive の URL を入れてください" } : {})}>
              <TextField id="teirei-tpl-minutes" value={minutes} onChange={setMinutes} placeholder="https://docs.google.com/document/d/..." testId="fe2-teirei-tpl-minutes" invalid={bad(minutes)} />
            </FormField>
            <FormField label="資料のテンプレート（Google スライド）" htmlFor="teirei-tpl-slides" {...(bad(slides) ? { error: "Drive の URL を入れてください" } : {})}>
              <TextField id="teirei-tpl-slides" value={slides} onChange={setSlides} placeholder="https://docs.google.com/presentation/d/..." testId="fe2-teirei-tpl-slides" invalid={bad(slides)} />
            </FormField>
            <FormField
              label="置き場のフォルダ"
              htmlFor="teirei-folder"
              help="作ったファイルはこのフォルダに入り、フォルダの共有を受け継ぎます。Drive共有 でフォルダを参加者のロールに共有しておいてください。"
              {...(bad(folder) ? { error: "Drive のフォルダの URL を入れてください" } : {})}
            >
              <TextField id="teirei-folder" value={folder} onChange={setFolder} placeholder="https://drive.google.com/drive/folders/..." testId="fe2-teirei-folder" invalid={bad(folder)} />
            </FormField>
            <p className={styles.note}>ファイルは Drive共有 で繋いだ Google アカウントで作ります。テンプレートとフォルダはそのアカウントから見える必要があります。</p>
            <div className={styles.actions}>
              <Button variant="secondary" onClick={onClose}>キャンセル</Button>
              <Button type="submit" disabled={invalid} testId="fe2-teirei-settings-save">保存</Button>
            </div>
          </Stack>
        </Form>
      </div>
    </Drawer>
  );
}
