// ダッシュボードのカスタマイズ (P3-2). A modal where each viewer shapes their own Home:
// reorder widgets (drag within a region), show/hide any widget, and switch the display
// density (通常 / コンパクト). Every change applies immediately and persists via UiStore
// (localStorage) — there is no separate 保存 step, so the dashboard behind the modal is
// a live preview. "既定に戻す" restores the default order/visibility/density.
//
// Reordering is scoped to a region (KPI strip / main column / right rail): a widget never
// crosses regions (the layout would break), matching how the dashboard renders. The three
// widget primitives are all from @dub/ui: Modal, SegmentedControl and SortableList (the
// design-system's one drag-to-reorder primitive — accessible pointer + keyboard drag).
import { Button, Icon, Modal, SegmentedControl, SortableList } from "@dub/ui";
import type { SortableReorderEvent } from "@dub/ui";
import { useUiStore, type HomeDensity } from "../../../store/uiStore.tsx";
import {
  HOME_REGIONS,
  mergeRegionOrder,
  regionOrdered,
  type HomeRegion,
  type HomeWidgetMeta,
} from "./homeLayout.ts";

const REGION_LABEL: Record<HomeRegion, string> = {
  kpi: "主要指標（KPI）",
  cards: "グラフカード",
  apps: "アプリランチャー",
  side: "サイドパネル",
};

const DENSITY_OPTIONS: { value: HomeDensity; label: string }[] = [
  { value: "comfortable", label: "通常" },
  { value: "compact", label: "コンパクト" },
];

/** Move an id to a new index within a list (used to translate a drop into the region's
 *  next id order). */
function moveTo(ids: string[], from: number, to: number): string[] {
  if (from < 0 || to < 0 || from === to) return ids;
  const next = ids.slice();
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return ids;
  next.splice(to, 0, moved);
  return next;
}

function RegionSection({ region, catalog }: { region: HomeRegion; catalog: HomeWidgetMeta[] }): JSX.Element {
  const order = useUiStore((s) => s.homeLayout.order);
  const hidden = useUiStore((s) => s.homeLayout.hidden);
  const setHomeWidgetHidden = useUiStore((s) => s.setHomeWidgetHidden);
  const setHomeWidgetOrder = useUiStore((s) => s.setHomeWidgetOrder);

  const items = regionOrdered(catalog, order, region);
  const hiddenSet = new Set(hidden);
  if (items.length === 0) return <></>;

  const onReorder = (e: SortableReorderEvent): void => {
    const ids = items.map((w) => w.id);
    const next = moveTo(ids, e.oldIndex, e.newIndex);
    setHomeWidgetOrder(mergeRegionOrder(catalog, order, region, next));
  };

  return (
    <section className="fe2-home-cust-region" data-testid={`fe2-home-cust-region-${region}`}>
      <h3 className="fe2-home-cust-region-title">{REGION_LABEL[region]}</h3>
      <SortableList<HomeWidgetMeta>
        items={items}
        getItemId={(w) => w.id}
        onReorder={onReorder}
        aria-label={`${REGION_LABEL[region]}の並べ替え`}
        testId={`fe2-home-cust-sortable-${region}`}
        renderItem={(w, ctx) => {
          const isHidden = hiddenSet.has(w.id);
          return (
            <div className="fe2-home-cust-row" data-testid={`fe2-home-cust-row-${w.id}`} data-hidden={isHidden}>
              <span
                className="fe2-home-cust-grip"
                aria-label="ドラッグして並べ替え"
                {...ctx.dragHandleProps}
              >
                <Icon name="drag" />
              </span>
              <span className="fe2-home-cust-label">{w.label}</span>
              <button
                type="button"
                className="fe2-home-cust-toggle"
                aria-pressed={!isHidden}
                data-testid={`fe2-home-cust-toggle-${w.id}`}
                onClick={() => setHomeWidgetHidden(w.id, !isHidden)}
              >
                {isHidden ? "表示する" : "非表示"}
              </button>
            </div>
          );
        }}
      />
    </section>
  );
}

export function HomeCustomize({
  open,
  onClose,
  catalog,
}: {
  open: boolean;
  onClose: () => void;
  catalog: HomeWidgetMeta[];
}): JSX.Element {
  const density = useUiStore((s) => s.homeDensity);
  const setHomeDensity = useUiStore((s) => s.setHomeDensity);
  const resetHomeLayout = useUiStore((s) => s.resetHomeLayout);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="ダッシュボードのカスタマイズ"
      size="md"
      testId="fe2-home-customize-modal"
      footer={
        <>
          <Button variant="ghost" onClick={resetHomeLayout} testId="fe2-home-customize-reset">
            <Icon name="refresh" />
            既定に戻す
          </Button>
          <Button variant="primary" onClick={onClose} testId="fe2-home-customize-done">
            完了
          </Button>
        </>
      }
    >
      <div className="fe2-home-cust">
        <section className="fe2-home-cust-density" data-testid="fe2-home-cust-density">
          <SegmentedControl<HomeDensity>
            caption="表示密度"
            captionTestId="fe2-home-cust-density-caption"
            options={DENSITY_OPTIONS.map((o) => ({ value: o.value, label: o.label, testId: `fe2-home-density-${o.value}` }))}
            value={density}
            onChange={setHomeDensity}
            aria-label="表示密度"
          />
          <p className="fe2-home-cust-help">
            項目をドラッグして並べ替え、「非表示」で自分のダッシュボードに合わせられます。設定はこの端末に保存されます。
          </p>
        </section>

        {HOME_REGIONS.map((region) => (
          <RegionSection key={region} region={region} catalog={catalog} />
        ))}
      </div>
    </Modal>
  );
}
