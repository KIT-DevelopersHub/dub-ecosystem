import type { identity } from "@dub/types";
import { Badge, Switch } from "@dub/ui";
import { toggleDomain, togglePermission, domainSelectionState, type CatalogEntry } from "../lib/permissionMatrix";
import { groupByApp, type AppGroup } from "../lib/appGroups";
import { appAccessLevel } from "../lib/appAccessMatrix";
import { domainLabel, permissionLabel, permissionDescription } from "../lib/permissionLabels";
import { AppAccessRow } from "./AppAccessRow";

// The role matrix is grouped BY LAUNCHER APP (@dub/types APP_MANIFEST): one section per
// app (メール / イベント / タスク・ガント / 名簿・ロール管理 …), each holding that app's access
// control (有効化 + 閲覧/編集) AND its fine-grained capability permissions nested underneath —
// so an app is configured in one place instead of split across a separate "アプリのアクセス権"
// block and a floating capability section. Cross-cutting/system permissions with no
// member-facing app collect in one trailing 「共通・システム連携」 group (MECE). Grouping is
// purely presentational; the RBAC keys and their effects are unchanged (see lib/appGroups).
//
// Design-system tokens (@dub/tokens) with literal fallbacks so the matrix still reads
// correctly if a token is ever absent. Each capability is an on/off toggle (@dub/ui Switch)
// with an always-visible plain-Japanese description underneath; enabled rows get a success
// tint so on/off is legible at a glance, not only from the toggle.
const cardStyle: React.CSSProperties = {
  border: "1px solid var(--dub-color-border-default, #dde1e9)",
  borderRadius: 8,
  padding: 12,
  marginBottom: 12,
  background: "var(--dub-color-surface-base, #ffffff)",
};
const legendRowStyle: React.CSSProperties = { display: "flex", gap: 8, alignItems: "center", width: "100%" };
const groupTitleStyle: React.CSSProperties = { fontWeight: 700, fontSize: 15 };
const groupHintStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 12.5, marginTop: 2, lineHeight: 1.45 };
const countStyle: React.CSSProperties = { marginLeft: "auto", color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 13 };
const subHeadStyle: React.CSSProperties = {
  fontWeight: 600,
  fontSize: 12.5,
  color: "var(--dub-color-text-muted, #6f7a90)",
  margin: "10px 2px 2px",
};
// Two-column grid for the permission rows: halves the vertical scroll length vs a single
// full-width column. The min track width (460px) is wide enough that only two columns fit a
// normal admin panel, so it stays a true 2-column layout instead of packing 3–4 columns on
// wide screens; `min(100%, …)` lets it collapse to one full-width column on a narrow
// (mobile) viewport without overflowing.
const gridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 460px), 1fr))",
  gap: 4,
};
const appsWrapStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };
const rowBaseStyle: React.CSSProperties = {
  display: "flex",
  gap: 10,
  alignItems: "flex-start",
  padding: "8px 8px",
  borderRadius: 6,
};
const rowOnStyle: React.CSSProperties = { background: "var(--dub-color-success-50, #ecfdf3)" };
const switchWrapStyle: React.CSSProperties = { flex: 1, minWidth: 0 };
const labelBlockStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 };
const labelLineStyle: React.CSSProperties = { display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" };
const nameStyle: React.CSSProperties = { fontWeight: 600, fontSize: 14 };
const dangerousNameStyle: React.CSSProperties = { ...nameStyle, color: "var(--dub-color-danger-600, #d92d20)" };
const descStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 12.5, lineHeight: 1.45 };
const keyHintStyle: React.CSSProperties = {
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 11,
  fontFamily: "var(--dub-font-family-mono, monospace)",
};
const lockHintStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 11, fontWeight: 600 };
const badgeWrapStyle: React.CSSProperties = { flex: "none", paddingTop: 1 };

// How many "grantable units" in a group are ON / total: each app access row (on when its
// level is not off) plus each fine-grained capability key (on when selected). Communicates
// at a glance how much of the app is enabled for the role.
function groupCounts(
  group: AppGroup,
  selected: readonly identity.PermissionKey[],
): { on: number; total: number } {
  const sel = new Set(selected);
  let on = 0;
  for (const r of group.apps) if (appAccessLevel(selected, r) !== "off") on++;
  for (const e of group.entries) if (sel.has(e.key as identity.PermissionKey)) on++;
  return { on, total: group.apps.length + group.entries.length };
}

export function PermissionMatrix({
  catalog,
  selected,
  disabled,
  onChange,
  idPrefix = "fe7",
  lockedKeys = [],
}: {
  catalog: readonly CatalogEntry[];
  selected: readonly identity.PermissionKey[];
  disabled?: boolean;
  onChange: (next: identity.PermissionKey[]) => void;
  // testid namespace. Default "fe7" (single matrix per screen). Inline editors on the
  // role list pass a per-role prefix so multiple matrices never collide on the page.
  idPrefix?: string;
  // Keys that stay on and cannot be toggled off even when the rest of the matrix is
  // editable — e.g. identity:admin on the admin role (self-lockout guard).
  lockedKeys?: readonly identity.PermissionKey[];
}) {
  const groups = groupByApp(catalog);
  const locked = new Set(lockedKeys);

  const renderCapabilityRow = (e: CatalogEntry) => {
    const key = e.key as identity.PermissionKey;
    const checked = selected.includes(key);
    const isLocked = locked.has(key);
    const description = permissionDescription(e.key, e.description);
    return (
      <div key={e.key} style={{ ...rowBaseStyle, ...(checked ? rowOnStyle : null) }}>
        <div style={switchWrapStyle}>
          <Switch
            id={`${idPrefix}-sw-${e.key}`}
            checked={checked}
            disabled={disabled || isLocked}
            onChange={() => onChange(togglePermission(selected, key))}
            testId={`${idPrefix}-matrix-key-${e.key}`}
            label={
              <span style={labelBlockStyle}>
                <span style={labelLineStyle}>
                  <span style={e.dangerous ? dangerousNameStyle : nameStyle}>
                    {permissionLabel(e.key, e.name)}
                    {e.dangerous ? " ⚠" : ""}
                  </span>
                  <span style={keyHintStyle}>{e.key}</span>
                  {isLocked ? <span style={lockHintStyle}>🔒 固定</span> : null}
                </span>
                <span style={descStyle} data-testid={`${idPrefix}-matrix-desc-${e.key}`}>
                  {description}
                  {isLocked ? "（締め出し防止のため外せません）" : ""}
                </span>
              </span>
            }
          />
        </div>
        <span style={badgeWrapStyle}>
          <Badge tone={checked ? "success" : "neutral"} testId={`${idPrefix}-matrix-state-${e.key}`}>
            {checked ? "オン" : "オフ"}
          </Badge>
        </span>
      </div>
    );
  };

  return (
    <div data-testid={`${idPrefix}-permission-matrix`}>
      {groups.map((g) => {
        const { on, total } = groupCounts(g, selected);
        const capState = g.entries.length > 0 ? domainSelectionState(selected, g.entries) : null;
        // The 共通 group spans several system domains, so its capabilities read better with
        // a small domain sub-heading (ファイル / インフラ・デプロイ / 監査ログ …). App groups are a
        // single domain, so their capabilities render as one flat grid.
        const commonDomains = g.isCommon ? [...new Set(g.entries.map((e) => e.domain))] : [];
        return (
          <fieldset key={g.id} style={cardStyle} data-testid={`${idPrefix}-app-group-${g.id}`}>
            <legend style={{ width: "100%" }}>
              <span style={legendRowStyle}>
                {capState ? (
                  <input
                    type="checkbox"
                    aria-label={`${g.label}の詳細な権限をすべて切り替え`}
                    checked={capState.all}
                    ref={(el) => { if (el) el.indeterminate = capState.some && !capState.all; }}
                    disabled={disabled}
                    onChange={(e) => onChange(toggleDomain(selected, g.entries, e.target.checked, lockedKeys))}
                    data-testid={`${idPrefix}-matrix-domain-${g.id}`}
                  />
                ) : null}
                <span style={groupTitleStyle}>{g.label}</span>
                <span style={countStyle} data-testid={`${idPrefix}-matrix-count-${g.id}`}>
                  {on} / {total} 有効
                </span>
              </span>
            </legend>

            {g.apps.length > 0 ? (
              <div style={appsWrapStyle} data-testid={`${idPrefix}-app-access-${g.id}`}>
                {g.apps.map((row) => (
                  <AppAccessRow
                    key={row.id}
                    row={row}
                    selected={selected}
                    disabled={disabled}
                    onChange={onChange}
                    idPrefix={idPrefix}
                    lockedKeys={lockedKeys}
                    showAppName={g.apps.length > 1}
                  />
                ))}
              </div>
            ) : null}

            {g.entries.length > 0 ? (
              g.apps.length > 0 && !g.isCommon ? (
                <p style={groupHintStyle}>このアプリの詳細な権限</p>
              ) : null
            ) : null}

            {g.isCommon ? (
              commonDomains.map((dom) => (
                <div key={dom}>
                  <p style={subHeadStyle}>{domainLabel(dom)}</p>
                  <div style={gridStyle} data-testid={`${idPrefix}-matrix-grid-${dom}`}>
                    {g.entries.filter((e) => e.domain === dom).map(renderCapabilityRow)}
                  </div>
                </div>
              ))
            ) : g.entries.length > 0 ? (
              <div style={gridStyle} data-testid={`${idPrefix}-matrix-grid-${g.id}`}>
                {g.entries.map(renderCapabilityRow)}
              </div>
            ) : null}
          </fieldset>
        );
      })}
    </div>
  );
}
