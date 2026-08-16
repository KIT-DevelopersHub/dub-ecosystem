// @dub/ui component showcase — a static catalog that renders every primitive in
// its representative states (sizes / selected / disabled / icon / tones …). Reads
// only ./src + @dub/tokens; adds nothing to the public contract. Dev-only gallery.
import { useState, type ReactNode } from "react";
import {
  ThemeProvider,
  Button,
  IconButton,
  Icon,
  Spinner,
  Badge,
  Tag,
  Avatar,
  Tooltip,
  Popover,
  Form,
  FormField,
  TextField,
  Textarea,
  Select,
  Checkbox,
  Radio,
  Switch,
  DatePicker,
  SegmentedControl,
  Tabs,
  DataTable,
  Pagination,
  LoadMore,
  Modal,
  ConfirmDialog,
  Drawer,
  ToastProvider,
  useToast,
  Card,
  Stack,
  Grid,
  Divider,
  PageHeader,
  AppLauncher,
  Sidebar,
  EmptyState,
  ErrorState,
  SkeletonLoader,
  Skeleton,
  SkeletonList,
  SkeletonTable,
  SkeletonCard,
  RateLimitNotice,
  Timeline,
  MessageList,
} from "../src/index";
import type { ThemeName, ColumnDef, IconName } from "../src/types";

// ── layout helpers ───────────────────────────────────────────────────────────
function Section({ id, title, subtitle, children }: { id: string; title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section id={id} className="sc-section">
      <div className="sc-section-head">
        <h2>{title}</h2>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Example({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sc-example">
      <div className="sc-example-label">{label}</div>
      <div className="sc-row">{children}</div>
    </div>
  );
}

const SECTIONS: { id: string; label: string }[] = [
  { id: "segmented", label: "SegmentedControl" },
  { id: "buttons", label: "Button" },
  { id: "display", label: "Badge / Tag / Avatar" },
  { id: "icons", label: "Icon / Spinner" },
  { id: "inputs", label: "Inputs" },
  { id: "form", label: "Form" },
  { id: "tabs", label: "Tabs" },
  { id: "table", label: "DataTable" },
  { id: "paging", label: "Pagination" },
  { id: "overlays", label: "Overlays" },
  { id: "toast", label: "Toast" },
  { id: "layout", label: "Layout" },
  { id: "nav", label: "AppLauncher / Sidebar" },
  { id: "states", label: "States" },
  { id: "skeleton", label: "Skeleton" },
  { id: "timeline", label: "Timeline" },
  { id: "chat", label: "MessageList" },
];

// ── the star: SegmentedControl in many shapes ────────────────────────────────
function SegmentedShowcase() {
  const [view, setView] = useState<"day" | "week" | "month">("week");
  const [panel, setPanel] = useState<"overview" | "activity" | "settings">("overview");

  return (
    <Section id="segmented" title="SegmentedControl" subtitle="今回の主役 — mutually-exclusive options with a pill that glides under the selection. WAI-ARIA tablist, roving focus, prefers-reduced-motion aware.">
      <Example label="Sizes (sm / md / lg)">
        <SegmentedControl size="sm" aria-label="size sm" options={[{ value: "a", label: "One" }, { value: "b", label: "Two" }, { value: "c", label: "Three" }]} defaultValue="a" />
        <SegmentedControl size="md" aria-label="size md" options={[{ value: "a", label: "One" }, { value: "b", label: "Two" }, { value: "c", label: "Three" }]} defaultValue="b" />
        <SegmentedControl size="lg" aria-label="size lg" options={[{ value: "a", label: "One" }, { value: "b", label: "Two" }, { value: "c", label: "Three" }]} defaultValue="c" />
      </Example>

      <Example label="Option count (2 / 3 / 5)">
        <SegmentedControl aria-label="two" options={[{ value: "on", label: "On" }, { value: "off", label: "Off" }]} defaultValue="on" />
        <SegmentedControl aria-label="three" options={[{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }]} defaultValue="m" />
        <SegmentedControl aria-label="five" options={[{ value: "1", label: "Mon" }, { value: "2", label: "Tue" }, { value: "3", label: "Wed" }, { value: "4", label: "Thu" }, { value: "5", label: "Fri" }]} defaultValue="3" />
      </Example>

      <Example label="With leading icons">
        <SegmentedControl
          aria-label="with icons"
          options={[
            { value: "list", label: "List", icon: "list" },
            { value: "board", label: "Board", icon: "viewport" },
            { value: "cal", label: "Calendar", icon: "calendar" },
          ]}
          defaultValue="board"
        />
      </Example>

      <Example label="Caption + a disabled option">
        <SegmentedControl
          caption="Visibility"
          options={[
            { value: "pub", label: "Public" },
            { value: "team", label: "Team" },
            { value: "priv", label: "Private", disabled: true },
          ]}
          defaultValue="team"
        />
      </Example>

      <Example label="Controlled — value + onChange">
        <SegmentedControl
          aria-label="gantt scale"
          value={view}
          onChange={setView}
          options={[
            { value: "day", label: "Day" },
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
        />
        <span className="sc-panel">selected: <strong>{view}</strong></span>
      </Example>

      <Example label="Tab semantics — aria-controls drives a panel">
        <div className="sc-col">
          <SegmentedControl
            aria-label="section tabs"
            value={panel}
            onChange={setPanel}
            options={[
              { value: "overview", label: "Overview", icon: "home", controls: "seg-panel" },
              { value: "activity", label: "Activity", icon: "history", controls: "seg-panel" },
              { value: "settings", label: "Settings", icon: "settings", controls: "seg-panel" },
            ]}
          />
          <div id="seg-panel" className="sc-panel">
            {panel === "overview" && "Overview panel — project summary."}
            {panel === "activity" && "Activity panel — recent changes."}
            {panel === "settings" && "Settings panel — configuration."}
          </div>
        </div>
      </Example>
    </Section>
  );
}

function ButtonShowcase() {
  const variants = ["primary", "secondary", "ghost", "danger"] as const;
  return (
    <Section id="buttons" title="Button / IconButton" subtitle="4 variants × 3 sizes, loading, disabled, and icon slots.">
      {variants.map((v) => (
        <Example key={v} label={v}>
          <Button variant={v} size="sm">Small</Button>
          <Button variant={v} size="md">Medium</Button>
          <Button variant={v} size="lg">Large</Button>
          <Button variant={v} iconLeft={<Icon name="plus" />}>Icon left</Button>
          <Button variant={v} iconRight={<Icon name="chevron-right" />}>Icon right</Button>
          <Button variant={v} loading>Loading</Button>
          <Button variant={v} disabled>Disabled</Button>
        </Example>
      ))}
      <Example label="IconButton (icon-only, labelled)">
        <IconButton name="search" aria-label="検索" />
        <IconButton name="edit" aria-label="編集" variant="secondary" />
        <IconButton name="trash" aria-label="削除" variant="danger" />
        <IconButton name="settings" aria-label="設定" variant="ghost" size="lg" />
        <IconButton name="refresh" aria-label="更新" loading />
      </Example>
    </Section>
  );
}

function DisplayShowcase() {
  const tones = ["neutral", "brand", "success", "warning", "danger", "info"] as const;
  return (
    <Section id="display" title="Badge / Tag / Avatar" subtitle="Status tones, removable tags, initials + image avatars.">
      <Example label="Badge — all tones">
        {tones.map((t) => (
          <Badge key={t} tone={t}>{t}</Badge>
        ))}
      </Example>
      <Example label="Tag — plain and removable">
        <Tag>plain</Tag>
        <Tag tone="brand">brand</Tag>
        <Tag tone="success" onRemove={() => {}}>removable</Tag>
        <Tag tone="info" onRemove={() => {}}>filter: open</Tag>
      </Example>
      <Example label="Avatar — sizes, initials & image">
        <Avatar name="Kota Takaoka" size="sm" />
        <Avatar name="Kota Takaoka" size="md" />
        <Avatar name="Kota Takaoka" size="lg" />
        <Avatar name="Dub User" src="https://i.pravatar.cc/80?img=12" size="lg" />
      </Example>
    </Section>
  );
}

function IconShowcase() {
  const icons: IconName[] = ["home", "calendar", "check-square", "bell", "users", "settings", "search", "plus", "edit", "trash", "inbox", "chat", "flag", "clock", "folder", "shield"];
  return (
    <Section id="icons" title="Icon / Spinner" subtitle="Closed IconName union (Lucide subset) + loading spinner.">
      <Example label="Icons (md)">
        {icons.map((n) => (
          <span key={n} title={n} style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", gap: 4, width: 64 }}>
            <Icon name={n} aria-label={n} />
            <span style={{ fontSize: 10, opacity: 0.6 }}>{n}</span>
          </span>
        ))}
      </Example>
      <Example label="Icon sizes">
        <Icon name="bell" size="sm" aria-label="sm" />
        <Icon name="bell" size="md" aria-label="md" />
        <Icon name="bell" size="lg" aria-label="lg" />
      </Example>
      <Example label="Spinner sizes">
        <Spinner size="sm" />
        <Spinner size="md" />
        <Spinner size="lg" />
      </Example>
    </Section>
  );
}

function InputShowcase() {
  const [text, setText] = useState("hello");
  const [area, setArea] = useState("");
  const [sel, setSel] = useState<string | null>("b");
  const [check, setCheck] = useState(true);
  const [radio, setRadio] = useState("r1");
  const [on, setOn] = useState(true);
  const [date, setDate] = useState<string | null>("2026-08-17");
  return (
    <Section id="inputs" title="Inputs" subtitle="TextField / Textarea / Select / Checkbox / Radio / Switch / DatePicker — with invalid & disabled states.">
      <Example label="TextField — sizes / invalid / disabled">
        <TextField id="tf-sm" size="sm" value={text} onChange={setText} placeholder="small" />
        <TextField id="tf-md" size="md" value={text} onChange={setText} placeholder="medium" />
        <TextField id="tf-lg" size="lg" value={text} onChange={setText} placeholder="large" />
        <TextField id="tf-inv" value="bad" onChange={() => {}} invalid />
        <TextField id="tf-dis" value="locked" onChange={() => {}} disabled />
      </Example>
      <Example label="Textarea / Select">
        <Textarea id="ta" value={area} onChange={setArea} placeholder="複数行入力…" rows={3} />
        <Select
          id="sel"
          value={sel}
          onChange={setSel}
          options={[{ value: "a", label: "Option A" }, { value: "b", label: "Option B" }, { value: "c", label: "Option C (disabled)", disabled: true }]}
          placeholder="選択…"
        />
      </Example>
      <Example label="Checkbox / Radio / Switch">
        <Checkbox id="cb" checked={check} onChange={setCheck} label="Checkbox" />
        <Checkbox id="cb2" checked={false} onChange={() => {}} label="Disabled" disabled />
        <Radio id="r1" name="r" value="r1" checked={radio === "r1"} onChange={setRadio} label="Radio 1" />
        <Radio id="r2" name="r" value="r2" checked={radio === "r2"} onChange={setRadio} label="Radio 2" />
        <Switch id="sw" checked={on} onChange={setOn} label="Switch" />
      </Example>
      <Example label="DatePicker (native)">
        <DatePicker id="dp" value={date} onChange={setDate} />
        <DatePicker id="dp-dis" value={date} onChange={() => {}} disabled />
      </Example>
    </Section>
  );
}

function FormShowcase() {
  const [name, setName] = useState("");
  return (
    <Section id="form" title="Form / FormField" subtitle="Label, required marker, help text, and inline error wiring (aria-invalid + aria-describedby).">
      <div style={{ maxWidth: 420 }}>
        <Form onSubmit={() => {}}>
          <FormField label="表示名" htmlFor="f-name" required help="チームに表示される名前です">
            <TextField id="f-name" value={name} onChange={setName} placeholder="例: 高岡 己太朗" />
          </FormField>
          <FormField label="メール" htmlFor="f-mail" error="メール形式が正しくありません">
            <TextField id="f-mail" value="not-an-email" onChange={() => {}} type="email" invalid aria-describedby="f-mail-error" />
          </FormField>
          <Button type="submit">送信</Button>
        </Form>
      </div>
    </Section>
  );
}

function TabsShowcase() {
  const [active, setActive] = useState("t1");
  return (
    <Section id="tabs" title="Tabs" subtitle="Underline tab strip (distinct from SegmentedControl's pill).">
      <Tabs
        activeId={active}
        onChange={setActive}
        items={[
          { id: "t1", label: "概要" },
          { id: "t2", label: "メンバー" },
          { id: "t3", label: "設定" },
          { id: "t4", label: "無効", disabled: true },
        ]}
      />
      <div className="sc-panel" style={{ marginTop: 12 }}>Active tab: {active}</div>
    </Section>
  );
}

type Person = { id: string; name: string; role: string; tasks: number };
function TableShowcase() {
  const [sort, setSort] = useState({ key: "name", direction: "asc" as "asc" | "desc" });
  const [selected, setSelected] = useState<string[]>(["p2"]);
  const rows: Person[] = [
    { id: "p1", name: "Aoi", role: "Admin", tasks: 12 },
    { id: "p2", name: "Ren", role: "Member", tasks: 5 },
    { id: "p3", name: "Yui", role: "Member", tasks: 9 },
  ];
  const columns: ColumnDef<Person>[] = [
    { key: "name", header: "名前", cell: (r) => r.name, sortable: true },
    { key: "role", header: "ロール", cell: (r) => <Badge tone={r.role === "Admin" ? "brand" : "neutral"}>{r.role}</Badge> },
    { key: "tasks", header: "タスク", cell: (r) => r.tasks, align: "right", sortable: true },
  ];
  return (
    <Section id="table" title="DataTable" subtitle="Sortable headers, row selection, loading & empty states.">
      <Example label="Populated (sortable + selection)">
        <div style={{ width: "100%" }}>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            sort={sort}
            onSortChange={setSort}
            selection={{ selectedKeys: selected, onChange: setSelected }}
          />
        </div>
      </Example>
      <Example label="Loading">
        <div style={{ width: "100%" }}>
          <DataTable columns={columns} rows={[]} rowKey={(r) => r.id} loading />
        </div>
      </Example>
      <Example label="Empty">
        <div style={{ width: "100%" }}>
          <DataTable columns={columns} rows={[]} rowKey={(r) => r.id} emptyState={<EmptyState title="データがありません" description="まだ行がありません。" icon="inbox" />} />
        </div>
      </Example>
    </Section>
  );
}

function PagingShowcase() {
  const [page, setPage] = useState(2);
  const [loading, setLoading] = useState(false);
  return (
    <Section id="paging" title="Pagination / LoadMore" subtitle="Offset paging (totalCount APIs) vs cursor load-more (no auto-fire).">
      <Example label="Pagination">
        <Pagination page={page} pageSize={10} totalCount={95} onPageChange={setPage} />
      </Example>
      <Example label="LoadMore">
        <LoadMore hasMore loading={loading} onLoadMore={() => { setLoading(true); setTimeout(() => setLoading(false), 800); }} />
        <LoadMore hasMore={false} onLoadMore={() => {}} />
      </Example>
    </Section>
  );
}

function OverlayShowcase() {
  const [modal, setModal] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [drawer, setDrawer] = useState(false);
  return (
    <Section id="overlays" title="Modal / ConfirmDialog / Drawer / Popover" subtitle="Click to open each overlay.">
      <Example label="Triggers">
        <Button onClick={() => setModal(true)}>Open Modal</Button>
        <Button variant="danger" onClick={() => setConfirm(true)}>Delete… (Confirm)</Button>
        <Button variant="secondary" onClick={() => setDrawer(true)}>Open Drawer</Button>
        <Popover trigger={<Button variant="ghost">Popover ▾</Button>} placement="bottom">
          <div style={{ padding: 12, minWidth: 180 }}>
            <p style={{ margin: "0 0 8px" }}>Popover content</p>
            <Button size="sm">Action</Button>
          </div>
        </Popover>
      </Example>

      <Modal open={modal} onClose={() => setModal(false)} title="Modal title" footer={<><Button variant="ghost" onClick={() => setModal(false)}>キャンセル</Button><Button onClick={() => setModal(false)}>OK</Button></>}>
        <p>Modal 本文。overlay クリックまたは Esc で閉じます。</p>
      </Modal>

      <ConfirmDialog
        open={confirm}
        title="削除しますか？"
        message="この操作は取り消せません。"
        danger
        confirmLabel="削除する"
        cancelLabel="やめる"
        onConfirm={() => setConfirm(false)}
        onCancel={() => setConfirm(false)}
      />

      <Drawer open={drawer} onClose={() => setDrawer(false)} title="Drawer" side="right">
        <p>右から出るドロワー。</p>
      </Drawer>
    </Section>
  );
}

function ToastButtons() {
  const toast = useToast();
  return (
    <Example label="Fire a toast (error sticks until closed)">
      <Button onClick={() => toast.show({ kind: "success", title: "保存しました" })}>Success</Button>
      <Button variant="secondary" onClick={() => toast.show({ kind: "info", title: "お知らせ", description: "新しい機能があります。" })}>Info</Button>
      <Button variant="secondary" onClick={() => toast.show({ kind: "warning", title: "注意", description: "容量が残りわずかです。" })}>Warning</Button>
      <Button variant="danger" onClick={() => toast.show({ kind: "error", title: "失敗しました", description: "もう一度お試しください。" })}>Error</Button>
    </Example>
  );
}

function ToastShowcase() {
  return (
    <Section id="toast" title="Toast" subtitle="4 kinds. Authoritative contract lives in @dub/ui; error toasts do not auto-dismiss.">
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>
    </Section>
  );
}

function LayoutShowcase() {
  return (
    <Section id="layout" title="Layout — Card / Stack / Grid / Divider / PageHeader" subtitle="Composition primitives.">
      <Example label="PageHeader">
        <div style={{ width: "100%" }}>
          <PageHeader title="ダッシュボード" description="今週のアクティビティ" actions={<Button iconLeft={<Icon name="plus" />}>新規</Button>} />
        </div>
      </Example>
      <Example label="Card">
        <Card header={<strong>Card header</strong>} footer={<Button size="sm" variant="ghost">Footer action</Button>}>
          <p style={{ margin: 0 }}>Card 本文。padded=true。</p>
        </Card>
        <Card padded={false}>
          <div style={{ padding: 8 }}>padded=false</div>
        </Card>
      </Example>
      <Example label="Grid (12 cols) + Stack">
        <div style={{ width: "100%" }}>
          <Grid columns={12} gap={3}>
            {[4, 4, 4].map((_, i) => (
              <div key={i} style={{ gridColumn: "span 4", padding: 12, background: "var(--dub-color-surface-sunken)", borderRadius: 8 }}>col {i + 1}</div>
            ))}
          </Grid>
          <Divider />
          <Stack direction="row" gap={2}>
            <Badge tone="brand">A</Badge>
            <Badge tone="success">B</Badge>
            <Badge tone="warning">C</Badge>
          </Stack>
        </div>
      </Example>
    </Section>
  );
}

function NavShowcase() {
  return (
    <Section id="nav" title="AppLauncher / Sidebar" subtitle="Waffle app launcher (with a greyed release-gated tile) and router-free sidebar.">
      <Example label="AppLauncher (click the waffle)">
        <AppLauncher
          title="アプリ"
          items={[
            { id: "home", label: "ホーム", icon: "home" },
            { id: "tasks", label: "タスク", icon: "check-square", badgeCount: 3 },
            { id: "mail", label: "メール", icon: "inbox" },
            { id: "chat", label: "チャット", icon: "chat" },
            { id: "members", label: "メンバー", icon: "users" },
            { id: "soon", label: "準備中", icon: "clock", disabled: true, disabledReason: "近日公開" },
          ]}
        />
      </Example>
      <Example label="Sidebar">
        <div style={{ width: 240, border: "1px solid var(--dub-color-border-default)", borderRadius: 8, overflow: "hidden" }}>
          <Sidebar
            activeId="tasks"
            items={[
              { id: "home", label: "ホーム", icon: "home" },
              { id: "tasks", label: "タスク", icon: "check-square", badgeCount: 5 },
              { id: "events", label: "イベント", icon: "calendar" },
              { id: "settings", label: "設定", icon: "settings", children: [
                { id: "roles", label: "ロール", icon: "shield" },
                { id: "members", label: "メンバー", icon: "users" },
              ] },
            ]}
          />
        </div>
      </Example>
    </Section>
  );
}

function StatesShowcase() {
  return (
    <Section id="states" title="States — EmptyState / ErrorState / SkeletonLoader" subtitle="Empty, error (with retry) and a text skeleton.">
      <Example label="EmptyState">
        <EmptyState title="タスクがありません" description="新しいタスクを作成しましょう。" icon="check-square" action={<Button size="sm">タスクを作成</Button>} />
      </Example>
      <Example label="ErrorState">
        <ErrorState error={{ code: "FORBIDDEN", message: "この操作を行う権限がありません。", correlationId: "req_abc123" }} onRetry={() => {}} />
      </Example>
      <Example label="SkeletonLoader (legacy text block)">
        <div style={{ width: 320 }}>
          <SkeletonLoader lines={4} />
        </div>
      </Example>
    </Section>
  );
}

function SkeletonShowcase() {
  return (
    <Section id="skeleton" title="Skeleton family" subtitle="Loading placeholders — never a bare blank. Skeleton / SkeletonList / SkeletonTable / SkeletonCard.">
      <Example label="Skeleton variants">
        <Skeleton variant="text" width={200} />
        <Skeleton variant="circle" width={40} height={40} />
        <Skeleton variant="rect" width={120} height={64} />
      </Example>
      <Example label="SkeletonList (with avatar)">
        <div style={{ width: 320 }}><SkeletonList rows={3} avatar /></div>
      </Example>
      <Example label="SkeletonTable">
        <div style={{ width: 420 }}><SkeletonTable rows={3} columns={4} /></div>
      </Example>
      <Example label="SkeletonCard">
        <div style={{ width: 260 }}><SkeletonCard media lines={2} /></div>
      </Example>
    </Section>
  );
}

function TimelineShowcase() {
  const [scale, setScale] = useState<"day" | "week" | "month">("week");
  const base = Date.UTC(2026, 7, 10);
  const day = 86_400_000;
  return (
    <Section id="timeline" title="Timeline (Gantt)" subtitle="Data-agnostic Gantt: bars, progress, dependency links, scale switcher, and a rate-limit banner example below.">
      <div style={{ width: "100%" }}>
        <Timeline
          scale={scale}
          onScaleChange={setScale}
          rows={[
            { id: "a", label: "設計", startMs: base, endMs: base + 3 * day, progressPercent: 100 },
            { id: "b", label: "実装", startMs: base + 3 * day, endMs: base + 9 * day, progressPercent: 60 },
            { id: "c", label: "レビュー", startMs: base + 8 * day, endMs: base + 11 * day, progressPercent: 20 },
            { id: "d", label: "未スケジュール", startMs: null, endMs: null },
          ]}
          dependencies={[
            { id: "d1", fromId: "a", toId: "b" },
            { id: "d2", fromId: "b", toId: "c", violated: true },
          ]}
        />
      </div>
      <div style={{ marginTop: 16, width: "100%" }}>
        <div className="sc-example-label">RateLimitNotice</div>
        <RateLimitNotice serviceLabel="メール送信API" active recoversAt={new Date(Date.now() + 90_000).toISOString()} />
      </div>
    </Section>
  );
}

function ChatShowcase() {
  return (
    <Section id="chat" title="MessageList (Chat)" subtitle="Day dividers, unread divider, reactions, and pending/failed send states.">
      <div style={{ width: "100%", maxWidth: 520, border: "1px solid var(--dub-color-border-default)", borderRadius: 8, padding: 8 }}>
        <MessageList
          unreadBeforeId="m3"
          onToggleReaction={() => {}}
          messages={[
            { id: "m1", authorName: "Aoi", body: "おはようございます！", timeLabel: "09:12", dayKey: "2026-08-16", dayLabel: "8月16日", reactions: [{ emoji: "👍", count: 2, mine: true }] },
            { id: "m2", authorName: "Ren", body: "PR 出しました 🎉", timeLabel: "09:15", dayKey: "2026-08-16", dayLabel: "8月16日", edited: true },
            { id: "m3", authorName: "Yui", body: "レビューします", timeLabel: "10:01", dayKey: "2026-08-17", dayLabel: "8月17日" },
            { id: "m4", authorName: "自分", body: "送信中…", timeLabel: "10:02", dayKey: "2026-08-17", state: "pending" },
            { id: "m5", authorName: "自分", body: "送信に失敗", timeLabel: "10:03", dayKey: "2026-08-17", state: "failed" },
          ]}
        />
      </div>
    </Section>
  );
}

// ── root ─────────────────────────────────────────────────────────────────────
export function Showcase() {
  const [theme, setTheme] = useState<ThemeName>("light");
  return (
    <ThemeProvider theme={theme}>
      <div className="sc-app">
        <header className="sc-topbar">
          <div>
            <h1>@dub/ui — Component Showcase</h1>
            <p className="sc-sub">DevHub 共通コアコンポーネント カタログ · @dub/tokens 準拠 · {SECTIONS.length} sections</p>
          </div>
          <div className="sc-toc">
            {SECTIONS.map((s) => (
              <a key={s.id} href={`#${s.id}`}>{s.label}</a>
            ))}
          </div>
          <SegmentedControl
            aria-label="theme"
            value={theme}
            onChange={setTheme}
            options={[
              { value: "light", label: "Light", icon: "home" },
              { value: "dark", label: "Dark", icon: "settings" },
            ]}
          />
        </header>
        <main className="sc-main">
          <SegmentedShowcase />
          <ButtonShowcase />
          <DisplayShowcase />
          <IconShowcase />
          <InputShowcase />
          <FormShowcase />
          <TabsShowcase />
          <TableShowcase />
          <PagingShowcase />
          <OverlayShowcase />
          <ToastShowcase />
          <LayoutShowcase />
          <NavShowcase />
          <StatesShowcase />
          <SkeletonShowcase />
          <TimelineShowcase />
          <ChatShowcase />
        </main>
      </div>
    </ThemeProvider>
  );
}
