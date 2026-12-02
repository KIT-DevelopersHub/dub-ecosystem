// アジェンダ: セクション (連絡事項・要望と返答・各チームの進捗 …) を足し引き・ドラッグで並べ替え、
// 各セクションの項目 (本文 + 返答・補足) を書く。「次の回にも項目を残す」を付けたセクションは次の回へ項目ごとコピーされる。
import { Button, Checkbox, Icon, IconButton, SortableList, Textarea, TextField } from "@dub/ui";
import { teirei } from "@dub/types";
import styles from "../teirei.module.css";

type Sections = teirei.AgendaSection[];

export function AgendaEditor({ sections, disabled, onChange }: {
  sections: Sections;
  disabled: boolean;
  onChange: (fn: (s: Sections) => Sections) => void;
}): JSX.Element {
  const patch = (id: string, fn: (s: teirei.AgendaSection) => teirei.AgendaSection) => onChange((all) => all.map((s) => (s.id === id ? fn(s) : s)));
  const patchItem = (sid: string, iid: string, p: Partial<teirei.AgendaItem>) =>
    patch(sid, (s) => ({ ...s, items: s.items.map((i) => (i.id === iid ? { ...i, ...p } : i)) }));

  return (
    <div className={styles.tabBody}>
      {sections.length === 0 && <p className={styles.note}>セクションがありません。「セクションを追加」から足します。</p>}
      <SortableList<teirei.AgendaSection>
        items={sections}
        getItemId={(s) => s.id}
        disabled={disabled}
        aria-label="アジェンダのセクション（ドラッグで並び替え）"
        testId="fe2-teirei-sections"
        className={styles.sortList}
        onReorder={({ oldIndex, newIndex }) =>
          onChange((all) => {
            const next = [...all];
            const [moved] = next.splice(oldIndex, 1);
            if (moved) next.splice(newIndex, 0, moved);
            return next;
          })
        }
        renderItem={(s, ctx) => (
          <section className={styles.sectionCard} data-dragging={ctx.isDragging || undefined} data-testid={`fe2-teirei-section-${s.id}`} aria-label={s.title || "無題のセクション"}>
            <header className={styles.sectionHead}>
              {!disabled && (
                <span className={styles.dragHandle} aria-label="ドラッグして並び替え" {...ctx.dragHandleProps}>
                  <Icon name="drag" />
                </span>
              )}
              <div className={styles.sectionTitle}>
                <TextField id={`teirei-sec-${s.id}-title`} value={s.title} onChange={(title) => patch(s.id, (x) => ({ ...x, title }))} placeholder="セクションの見出し" disabled={disabled} testId={`fe2-teirei-section-title-${s.id}`} />
              </div>
              <div className={styles.sectionPresenter}>
                <TextField id={`teirei-sec-${s.id}-presenter`} value={s.presenter} onChange={(presenter) => patch(s.id, (x) => ({ ...x, presenter }))} placeholder="話す人 (任意)" disabled={disabled} />
              </div>
              <IconButton name="trash" size="sm" aria-label={`${s.title || "セクション"}を削除`} disabled={disabled} onClick={() => onChange((all) => all.filter((x) => x.id !== s.id))} testId={`fe2-teirei-section-delete-${s.id}`} />
            </header>
            <ol className={styles.items}>
              {s.items.map((it) => (
                <li key={it.id} className={styles.itemRow}>
                  <div className={styles.itemFields}>
                    <Textarea id={`teirei-item-${it.id}`} rows={1} autoGrow singleLine value={it.text} onChange={(text) => patchItem(s.id, it.id, { text })} placeholder="項目" disabled={disabled} testId={`fe2-teirei-item-${it.id}`} />
                    <Textarea id={`teirei-item-${it.id}-note`} rows={1} autoGrow value={it.note} onChange={(note) => patchItem(s.id, it.id, { note })} placeholder="返答・補足 (任意)" disabled={disabled} />
                  </div>
                  <IconButton name="x" size="sm" aria-label="項目を削除" disabled={disabled} onClick={() => patch(s.id, (x) => ({ ...x, items: x.items.filter((i) => i.id !== it.id) }))} />
                </li>
              ))}
            </ol>
            <footer className={styles.sectionFoot}>
              <Button size="sm" variant="secondary" disabled={disabled} onClick={() => patch(s.id, (x) => ({ ...x, items: [...x.items, { id: teirei.newLocalId("it"), text: "", note: "" }] }))} testId={`fe2-teirei-item-add-${s.id}`}>
                項目を追加
              </Button>
              <Checkbox id={`teirei-sec-${s.id}-keep`} checked={s.keepItems} onChange={(keepItems) => patch(s.id, (x) => ({ ...x, keepItems }))} label="次の回にも項目を残す" disabled={disabled} />
            </footer>
          </section>
        )}
      />
      <div>
        <Button
          variant="secondary"
          disabled={disabled || sections.length >= teirei.MEETING_SECTIONS_MAX}
          onClick={() => onChange((all) => [...all, { id: teirei.newLocalId("sec"), title: "", presenter: "", items: [], keepItems: false }])}
          testId="fe2-teirei-section-add"
        >
          セクションを追加
        </Button>
      </div>
    </div>
  );
}
