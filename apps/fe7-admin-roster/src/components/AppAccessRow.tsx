import type { identity } from "@dub/types";
import { Badge, SegmentedControl, Switch } from "@dub/ui";
import {
  appAccessLevel,
  setAppAccessLevel,
  toggleAppEnabled,
  type AppAccessLevel,
  type AppAccessRow as AppAccessRowData,
} from "../lib/appAccessMatrix";

// ONE app's access control inside a per-app group of the role matrix: a 有効化 Switch
// that, when ON, discloses a nested 「閲覧まで / 編集・作成まで」 level selector; turning it
// OFF collapses the selector (消えて畳まれる) and clears both keys. Extracted from the old
// standalone AppAccessSection so each launcher app can render its access toggle INSIDE its
// own app group (メール / イベント / …) alongside that app's fine-grained capabilities,
// instead of a separate floating "アプリのアクセス権" block. Purely presentational — all set
// logic lives in lib/appAccessMatrix and the RBAC keys/effects are unchanged.
const rowBaseStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "10px 10px",
  borderRadius: 6,
  border: "1px solid transparent",
};
const rowOnStyle: React.CSSProperties = {
  background: "var(--dub-color-success-50, #ecfdf3)",
  border: "1px solid var(--dub-color-success-200, #abefc6)",
};
const rowHeadStyle: React.CSSProperties = { display: "flex", gap: 10, alignItems: "center" };
const switchWrapStyle: React.CSSProperties = { flex: 1, minWidth: 0 };
const nameStyle: React.CSSProperties = { fontWeight: 600, fontSize: 14 };
const keyHintStyle: React.CSSProperties = {
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 11,
  fontFamily: "var(--dub-font-family-mono, monospace)",
};
const openHintStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 11 };
const badgeWrapStyle: React.CSSProperties = { flex: "none" };
const nestStyle: React.CSSProperties = {
  marginLeft: 46,
  paddingLeft: 12,
  borderLeft: "2px solid var(--dub-color-border-default, #dde1e9)",
  display: "flex",
  flexDirection: "column",
  gap: 4,
};
const nestLabelStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 12 };

const LEVEL_OPTIONS: { value: AppAccessLevel; label: string }[] = [
  { value: "view", label: "閲覧まで" },
  { value: "edit", label: "編集・作成まで" },
];

function levelBadge(level: AppAccessLevel): { tone: "success" | "neutral"; text: string } {
  if (level === "edit") return { tone: "success", text: "編集・作成" };
  if (level === "view") return { tone: "success", text: "閲覧" };
  return { tone: "neutral", text: "無効" };
}

export function AppAccessRow({
  row,
  selected,
  disabled,
  onChange,
  idPrefix = "fe7",
  lockedKeys = [],
  showAppName = true,
}: {
  row: AppAccessRowData;
  selected: readonly identity.PermissionKey[];
  disabled?: boolean;
  onChange: (next: identity.PermissionKey[]) => void;
  idPrefix?: string;
  // Per-app access keys that must stay granted (e.g. app:admin:view/edit on the admin
  // role) — the enable toggle + level selector are frozen ON to prevent self-lockout.
  lockedKeys?: readonly identity.PermissionKey[];
  // Whether the toggle label repeats the app name. A single-app group already names the app
  // in its heading, so it passes false (the toggle reads 「このアプリを有効化」); a multi-app
  // group (タスク・ガント / 名簿・ロール管理) passes true so each row says which app it is.
  showAppName?: boolean;
}) {
  const locked = new Set(lockedKeys);
  const level = appAccessLevel(selected, row);
  const enabled = level !== "off";
  const isLocked = locked.has(row.view) || locked.has(row.edit);
  const badge = levelBadge(level);

  return (
    <div style={{ ...rowBaseStyle, ...(enabled ? rowOnStyle : null) }} data-testid={`${idPrefix}-app-${row.id}`}>
      <div style={rowHeadStyle}>
        <div style={switchWrapStyle}>
          <Switch
            id={`${idPrefix}-appsw-${row.id}`}
            checked={enabled}
            disabled={disabled || isLocked}
            onChange={(next) => onChange(toggleAppEnabled(selected, row, next))}
            testId={`${idPrefix}-app-enable-${row.id}`}
            label={
              <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <span style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                  <span style={nameStyle}>{showAppName ? row.label : "このアプリを有効化"}</span>
                  <span style={keyHintStyle}>{row.id}</span>
                  {isLocked ? <span style={{ ...openHintStyle, fontWeight: 600 }}>🔒 固定</span> : null}
                </span>
                {row.openToAll ? <span style={openHintStyle}>ログイン中の全員に公開（無効化で運営限定にできます）</span> : null}
              </span>
            }
          />
        </div>
        <span style={badgeWrapStyle}>
          <Badge tone={badge.tone} testId={`${idPrefix}-app-state-${row.id}`}>
            {badge.text}
          </Badge>
        </span>
      </div>
      {enabled ? (
        <div style={nestStyle} data-testid={`${idPrefix}-app-level-${row.id}`}>
          <span style={nestLabelStyle}>許可する範囲</span>
          <SegmentedControl<AppAccessLevel>
            size="sm"
            aria-label={`${row.label} の許可範囲`}
            value={level}
            onChange={(next) => onChange(setAppAccessLevel(selected, row, next))}
            options={LEVEL_OPTIONS.map((o) => ({
              value: o.value,
              label: o.label,
              disabled: disabled || isLocked,
              testId: `${idPrefix}-app-level-${row.id}-${o.value}`,
            }))}
            testId={`${idPrefix}-app-level-seg-${row.id}`}
          />
        </div>
      ) : null}
    </div>
  );
}
