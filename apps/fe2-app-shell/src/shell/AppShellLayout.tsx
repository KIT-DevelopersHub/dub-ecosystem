// AppShellLayout (design 2-2, app-launcher model 凍結案 1-4-3). Composes @dub/ui
// AppShell/PageHeader/AppLauncher and wires nav aggregation, auth-driven user menu,
// badge injection, headerWidget slots and the routed content. FE2 does composition
// & wiring only — the visuals are FE1's.
//
// The persistent left sidebar is gone: tools now live behind the header AppLauncher
// (Chrome-waffle style), so mail (Gmail 3-pane) and chat (Slack) render full-width
// with no nested/double sidebar.
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AppShell, PageHeader, AppLauncher, Menu, Button, Icon, isImeComposing } from "@dub/ui";
import type { AppLauncherItem, MenuItem } from "@dub/ui";
import type { identity } from "@dub/types";
import type { NavEntry } from "../modules/types.tsx";
import type { ApiClient } from "../lib/api-client.tsx";
import { useAppCapability, useAuth, usePermissions } from "../auth/AuthProvider.tsx";
import { InquiryDialog } from "./inquiry/InquiryDialog.tsx";
import { AccountSettingsDialog } from "./AccountSettingsDialog.tsx";
import { createMailApi } from "../features/mail/mailApi.tsx";
import { MailApiProvider } from "../features/mail/MailProvider.tsx";
import { ForwardSettingsDialog } from "../features/mail/forward/ForwardSettingsDialog.tsx";
import { CommandPalette, type PaletteCommand } from "./CommandPalette.tsx";
import { createGlobalContentSearch } from "./globalContentSearch.ts";
import { ColorSettingsDialog } from "./ColorSettingsDialog.tsx";
import { ImpersonationBanner } from "./ImpersonationBanner.tsx";
import { HeaderAccountSwitcher } from "./HeaderAccountSwitcher.tsx";
import { ProfileReminderBanner, useMissingProfileKeys } from "./ProfileReminder.tsx";
import { isReleaseGatedFor } from "../lib/releaseGate.ts";
import { EVENT_DISABLED_REASON, isEventDisabled, useCurrentEventEnabledApps } from "../lib/eventApps.ts";
import { useUiStore } from "../store/uiStore.tsx";
import { createEventApi } from "../composition/appClients.tsx";
import { AiPanelHost } from "./ai/AiPanelHost.tsx";

type Can = (permission: identity.PermissionKey) => boolean;

// Shorten a long email so the shell title never overflows the header, keeping the
// domain (the part users scan for) and eliding the local part: `abcdef…@dub.jp`.
// A pure string transform — the header stays composition-only (visuals are FE1's).
export function truncateEmail(email: string, maxLen = 30): string {
  if (email.length <= maxLen) return email;
  const at = email.lastIndexOf("@");
  if (at <= 0) return `${email.slice(0, Math.max(1, maxLen - 1))}…`;
  const domain = email.slice(at); // includes "@"
  const keep = maxLen - domain.length - 1; // room for the ellipsis
  if (keep >= 1) return `${email.slice(0, keep)}…${domain}`;
  return `${email.slice(0, Math.max(1, maxLen - 1))}…`;
}

// The signed-in account's email once /me resolves, else null. Shown small & muted
// beside the DevHub brand — enough to confirm which account is active without
// dominating the header (the brand, not the address, is the primary label now).
function accountEmail(auth: ReturnType<typeof useAuth>): string | null {
  if (auth.status === "authenticated" && auth.me.user.email) return truncateEmail(auth.me.user.email);
  return null;
}

export interface AppShellLayoutProps {
  navEntries: NavEntry[];
  headerWidgets?: ComponentType[];
  // Widgets rendered BEFORE the 9-dot AppLauncher (e.g. the gantt event switcher),
  // so a context selector sits left of the app/utility icon cluster.
  leadingHeaderWidgets?: ComponentType[];
  onNavigate?: (path: string) => void;
  onLogout?: () => void;
  title?: string;
  // Shared api-client — when provided, the floating feedback widget is mounted for
  // authenticated users. Optional so unit tests can render the shell without it.
  api?: ApiClient;
  // Current route path — tells the AI panel what the viewer is looking at. Optional so unit
  // tests can render the shell without a router (the panel then shows ホーム).
  pathname?: string;
  children: ReactNode; // routed <Outlet/>
}

/** Cmd/Ctrl+J — open/close the AI panel (Dia/Chrome-style side panel shortcut). */
export function isAiPanelToggle(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j" && !isImeComposing(e);
}

// NavEntry[] -> @dub/ui AppLauncherItem[]: id keyed by path, badgeSource() hook
// injected as badgeCount (FE5 useUnreadCount / FE6 useChatUnreadTotal). An app the
// current viewer cannot open is HIDDEN (not greyed) so the launcher only lists apps
// the viewer is actually allowed to use.
//
// "Cannot open" mirrors the route access gate (router.tsx) so the launcher and a
// deep-link stay consistent — an app hidden here 403s on direct navigation, and vice
// versa. Two gates decide it:
//   1. Member release gate (lib/releaseGate / RequirePublished): an app that is not
//      member-published and not granted to the viewer's role (app:<id>:view) is hidden
//      for everyone except full admins (identity:admin).
//   2. Permission gate (RequirePermission): an app whose requiredPermissions the viewer
//      does not hold is hidden for EVERYONE — admins included — exactly matching the
//      route's own requiredPermissions guard.
// Shared by the launcher and the command palette so both surfaces list the same apps.
function canOpen(entry: NavEntry, can: Can): boolean {
  if (isReleaseGatedFor(entry.appId, can)) return false;
  return entry.requiredPermissions === undefined || entry.requiredPermissions.every((p) => can(p));
}

// A tile that folds a second app in (NavEntry.merged, e.g. マイタスク・ガント) stands for
// whichever of its apps the viewer can use: prefer the primary, fall back to the merged one
// (no access to the primary, or the current event doesn't use it). null = neither can open.
// `disabled` only when every openable app is unused by the current event.
export function resolveTile(
  entry: NavEntry,
  can: Can,
  eventEnabledApps: ReadonlySet<string> | null = null,
): { path: string; disabled: boolean } | null {
  const openable = [entry, ...(entry.merged ? [entry.merged] : [])].filter((e) => canOpen(e, can));
  if (openable.length === 0) return null;
  const usable = openable.find((e) => !isEventDisabled(e.appId, eventEnabledApps));
  return usable ? { path: usable.path, disabled: false } : { path: openable[0]!.path, disabled: true };
}

// 使うアプリ: an app the CURRENT event does not use is greyed (disabled + reason), never
// removed — the per-event choice made in イベント設定 (lib/eventApps). null = unknown.
export function toLauncherItems(
  navEntries: NavEntry[],
  can: Can,
  eventEnabledApps: ReadonlySet<string> | null = null,
): AppLauncherItem[] {
  return [...navEntries]
    .sort((a, b) => a.order - b.order)
    .flatMap((entry) => {
      // badgeSource is a React hook: call it for EVERY entry before filtering, so the
      // hook count stays stable when permissions resolve (else React #310).
      const badge = entry.badgeSource?.();
      const tile = resolveTile(entry, can, eventEnabledApps);
      if (!tile) return [];
      const item: AppLauncherItem = {
        id: entry.path,
        label: entry.label,
        icon: entry.icon,
        href: tile.path,
      };
      if (typeof badge === "number" && badge > 0) item.badgeCount = badge;
      if (tile.disabled) {
        item.disabled = true;
        item.disabledReason = EVENT_DISABLED_REASON;
      }
      return [item];
    });
}

// Derive extra ASCII search terms from an entry so a Japanese label ("メール") is still
// found by typing its route/app id ("mail"). The palette matches label + these.
function navKeywords(entry: NavEntry): string[] {
  const fromPath = entry.path.split("/").filter(Boolean);
  const own = entry.appId ? [entry.appId, ...fromPath] : fromPath;
  return entry.merged ? [...own, ...navKeywords(entry.merged), entry.merged.label] : own;
}

// Build the palette command list: every app the viewer can open (filtered identically
// to the launcher) plus the global self-service actions in their own section.
export function buildPaletteCommands(
  navEntries: NavEntry[],
  can: Can,
  actions: {
    onNavigate?: (path: string) => void;
    onOpenAccount?: () => void;
    onOpenInquiry?: () => void;
    onLogout?: () => void;
  },
): PaletteCommand[] {
  const apps = [...navEntries]
    .sort((a, b) => a.order - b.order)
    .flatMap((entry): PaletteCommand[] => {
      const tile = resolveTile(entry, can);
      if (!tile) return [];
      return [
        {
          id: `app:${entry.path}`,
          label: entry.label,
          group: "アプリ",
          icon: entry.icon,
          keywords: navKeywords(entry),
          run: () => actions.onNavigate?.(tile.path),
        },
      ];
    });

  const actionCmds: PaletteCommand[] = [];
  if (actions.onNavigate) {
    actionCmds.push({
      id: "action:home",
      label: "ホームへ移動",
      group: "アクション",
      icon: "home",
      keywords: ["home", "dashboard", "ホーム", "ダッシュボード"],
      run: () => actions.onNavigate?.("/"),
    });
  }
  if (actions.onOpenAccount) {
    actionCmds.push({
      id: "action:account",
      label: "アカウント設定",
      group: "アクション",
      icon: "user",
      keywords: ["account", "settings", "profile", "password", "設定", "プロフィール", "パスワード"],
      run: () => actions.onOpenAccount?.(),
    });
  }
  if (actions.onOpenInquiry) {
    actionCmds.push({
      id: "action:inquiry",
      label: "問い合わせ",
      group: "アクション",
      icon: "message-circle",
      keywords: ["inquiry", "feedback", "contact", "問い合わせ", "フィードバック", "名刺", "友達", "招待", "面談"],
      run: () => actions.onOpenInquiry?.(),
    });
  }
  if (actions.onLogout) {
    actionCmds.push({
      id: "action:logout",
      label: "ログアウト",
      group: "アクション",
      icon: "log-out",
      keywords: ["logout", "signout", "ログアウト"],
      run: () => actions.onLogout?.(),
    });
  }

  return [...apps, ...actionCmds];
}

export function AppShellLayout({
  navEntries,
  headerWidgets = [],
  leadingHeaderWidgets = [],
  onNavigate,
  onLogout,
  title = "DevHub",
  api,
  pathname = "/",
  children,
}: AppShellLayoutProps): JSX.Element {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const { can } = usePermissions();
  const eventEnabledApps = useCurrentEventEnabledApps(api, can("app:events:view") && can("event:read"));
  const [acctOpen, setAcctOpen] = useState(false);
  // カラー設定 (表示設定) dialog — theme lives inside it, not directly in the ⚙ menu.
  const [colorOpen, setColorOpen] = useState(false);
  // Self settings导线: offered only when a shared api-client is wired and the viewer is
  // signed in. Separate from FE7's admin roster.
  const showAccount = Boolean(api) && auth.status === "authenticated";
  const authed = auth.status === "authenticated";
  // 問い合わせ (feedback + 名刺/友達/面談 requests) — lives in the ⚙ menu; replaces the old
  // always-visible bottom-right feedback button. Same gate as アカウント設定 (needs the api).
  const [inquiryOpen, setInquiryOpen] = useState(false);
  // メール設定 (Gmail への自動転送): personal mail settings live in this same ⚙ menu, shown
  // only to viewers who can open メール at all (app tier + mail:read, like the launcher tile).
  const [mailSettingsOpen, setMailSettingsOpen] = useState(false);
  const mailCap = useAppCapability("mail");
  const showMailSettings = showAccount && mailCap.canView && can("mail:read");
  const mailApi = useMemo(() => (api ? createMailApi(api) : null), [api]);
  // #849 プロフィール未入力のリマインド: バナー + ⚙ とアカウント設定の点。全部入力済みなら空。
  const missingProfile = useMissingProfileKeys(showAccount ? api : undefined);
  const profileIncomplete = missingProfile.length > 0;

  // 右側の AI パネル (Dia のチャットのように常に横にいる AI)。開閉は localStorage に覚える。
  const aiPanelOpen = useUiStore((s) => s.aiPanelOpen) && authed;
  const toggleAiPanel = useUiStore((s) => s.toggleAiPanel);
  const setAiPanelOpen = useUiStore((s) => s.setAiPanelOpen);
  const eventApi = useMemo(() => (api ? createEventApi(api) : undefined), [api]);
  useEffect(() => {
    if (!authed) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (isAiPanelToggle(e)) {
        e.preventDefault();
        toggleAiPanel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [authed, toggleAiPanel]);

  // The ⚙ menu's contents — a short list of self-service行き先, each a single row that
  // either opens a dialog or fires an action:
  //   • アカウント設定 (needs the api-client) — display name / avatar / password / 参加情報.
  //   • カラー設定 (表示設定) — always available; opens the ColorSettingsDialog where テーマ
  //     (system/light/dark) is chosen. The three theme rows used to sit directly in this
  //     menu, which read oddly; folding them behind one カラー設定 row keeps the menu a tidy
  //     list of destinations and leaves room to grow (density/accent) inside the dialog.
  //     setTheme/localStorage永続/全アプリ波及/system時OS追従 are all unchanged.
  //   • 問い合わせ (needs the api-client) — feedback + 名刺/友達/面談 requests to 運営.
  //   • ログアウト — needs only onLogout, so it stays for any signed-in viewer even with no
  //     api wired. Last, under a divider, danger-toned — a 離脱/destructive action set apart.
  const settingsItems: MenuItem[] = [];
  if (showAccount) {
    settingsItems.push({
      id: "account-settings",
      label: "アカウント設定",
      icon: "user",
      onSelect: () => setAcctOpen(true),
      testId: "fe2-account-settings-open",
      badge: profileIncomplete,
    });
  }
  if (showMailSettings) {
    settingsItems.push({
      id: "mail-settings",
      label: "メール設定",
      icon: "inbox",
      onSelect: () => setMailSettingsOpen(true),
      testId: "fe2-mail-settings-open",
    });
  }
  settingsItems.push({
    id: "color-settings",
    label: "カラー設定",
    icon: "palette",
    onSelect: () => setColorOpen(true),
    testId: "fe2-color-settings-open",
  });
  if (showAccount) {
    settingsItems.push({
      id: "inquiry",
      label: "問い合わせ",
      icon: "message-circle",
      onSelect: () => setInquiryOpen(true),
      testId: "fe2-inquiry-open",
    });
  }
  if (authed && onLogout) {
    settingsItems.push({
      id: "logout",
      label: "ログアウト",
      icon: "log-out",
      tone: "danger",
      dividerBefore: settingsItems.length > 0,
      onSelect: onLogout,
      testId: "fe2-logout",
    });
  }

  const email = accountEmail(auth);
  // Brand-first header: "DevHub" (bold, primary) is the app label AND the home导线
  // — clicking it navigates back to "/" (the ubiquitous logo=home pattern). The
  // account email rides alongside, small & muted, so it never overshadows the brand.
  const brand = (
    <span className="fe2-brandline">
      <a
        href="/"
        className="fe2-brandline-home"
        data-testid="fe2-brand-home"
        onClick={(e) => {
          if (onNavigate) {
            e.preventDefault();
            onNavigate("/");
          }
        }}
      >
        {title}
      </a>
      {email ? (
        api ? (
          // 代理表示: identity:impersonate を持つ人にはメールがメンバー検索のドロップダウンになる。
          <HeaderAccountSwitcher api={api} email={email} />
        ) : (
          <span className="fe2-brandline-account" data-testid="fe2-header-account" title={email}>
            {email}
          </span>
        )
      ) : null}
    </span>
  );

  const pageHeader = (
    <PageHeader
      testId="fe2-shell-header"
      title={brand}
      actions={
        <>
          {/* Leading widgets (e.g. the gantt event switcher) sit LEFT of the 9-dot. */}
          {leadingHeaderWidgets.map((Widget, i) => (
            <Widget key={`lead-${i}`} />
          ))}
          {authed ? (
            // AI を頭に: ヘッダーの先頭側に文字付きで置く (⌘J / Ctrl+J でも開閉)。
            <span className="fe2-ai-toggle" title="AI アシスタント（⌘J / Ctrl+J）">
              <Button
                variant={aiPanelOpen ? "primary" : "secondary"}
                size="sm"
                iconLeft={<Icon name="sparkles" />}
                onClick={toggleAiPanel}
                testId="fe2-ai-panel-toggle"
              >
                AI
              </Button>
            </span>
          ) : null}
          <AppLauncher
            testId="fe2-app-launcher"
            title="アプリ"
            label="アプリ一覧"
            items={toLauncherItems(navEntries, can, eventEnabledApps)}
            {...(onNavigate ? { onSelect: (item: AppLauncherItem) => onNavigate(item.href ?? item.id) } : {})}
          />
          {headerWidgets.map((Widget, i) => (
            <Widget key={i} />
          ))}
          {settingsItems.length > 0 ? (
            // Settings (⚙) dropdown — the self-service container. アカウント設定 (display
            // name / avatar / password change), テーマ切替 (system/light/dark) and ログアウト
            // all live INSIDE it, so the header is just 9-dot / bell / ⚙ (uniform icon
            // row, no bare buttons). パスワード変更 is nested within アカウント設定 (unified),
            // and the logout flow's behaviour/API/authz are unchanged.
            <Menu
              testId="fe2-settings-menu"
              label="設定"
              menuLabel="設定"
              icon="settings"
              align="end"
              iconOnly
              items={settingsItems}
              badge={profileIncomplete}
              badgeLabel="プロフィールに未入力の項目があります"
            />
          ) : null}
        </>
      }
    />
  );

  // 代理表示中は ヘッダー最上段にバナー (sticky なのでどの画面でも常に見える)。
  const header = (
    <>
      {api ? <ImpersonationBanner api={api} /> : null}
      {showAccount ? <ProfileReminderBanner missing={missingProfile} onOpenSettings={() => setAcctOpen(true)} /> : null}
      {pageHeader}
    </>
  );

  // Cmd/Ctrl+K palette: apps mirror the launcher (same gating), actions mirror the ⚙
  // menu. Mounted only for authenticated viewers so the hotkey/commands match what a
  // signed-in user can actually do; the palette itself owns the open/close + shortcut.
  const paletteCommands = buildPaletteCommands(navEntries, can, {
    ...(onNavigate ? { onNavigate } : {}),
    ...(showAccount ? { onOpenAccount: () => setAcctOpen(true), onOpenInquiry: () => setInquiryOpen(true) } : {}),
    ...(authed && onLogout ? { onLogout } : {}),
  });
  // ①グローバル検索: task/event CONTENT results (see globalContentSearch.ts) — needs
  // both a live api-client and the viewer's own id (task search is self-scoped).
  // Undefined (not wired) when either is missing, which keeps the palette in its
  // existing app/action-only mode instead of erroring.
  // Memoized (onNavigate via a ref) so a re-render never hands the palette a new
  // function, which would re-run its search effect.
  const currentUserId = auth.status === "authenticated" ? auth.me.user.id : null;
  const hasNavigate = Boolean(onNavigate);
  const contentSearch = useMemo(
    () =>
      api && hasNavigate
        ? createGlobalContentSearch({
            api,
            queryClient,
            currentUserId,
            onNavigate: (path) => navigateRef.current?.(path),
          })
        : undefined,
    [api, hasNavigate, queryClient, currentUserId],
  );

  // No `sidebar` prop -> @dub/ui AppShell renders no left rail; main spans full width.
  return (
    <AppShell
      header={header}
      testId="fe2-shell"
      aside={
        aiPanelOpen ? (
          <AiPanelHost
            pathname={pathname}
            navEntries={navEntries}
            onClose={() => setAiPanelOpen(false)}
            {...(onNavigate ? { onNavigate } : {})}
            {...(eventApi ? { eventApi } : {})}
          />
        ) : undefined
      }
    >
      {children}
      {authed ? (
        <CommandPalette commands={paletteCommands} {...(contentSearch ? { contentSearch } : {})} />
      ) : null}
      {showAccount && api ? <InquiryDialog api={api} open={inquiryOpen} onClose={() => setInquiryOpen(false)} /> : null}
      {showAccount && api ? <AccountSettingsDialog api={api} open={acctOpen} onClose={() => setAcctOpen(false)} /> : null}
      {showMailSettings && mailApi ? (
        <MailApiProvider value={mailApi}>
          <ForwardSettingsDialog open={mailSettingsOpen} onClose={() => setMailSettingsOpen(false)} />
        </MailApiProvider>
      ) : null}
      <ColorSettingsDialog open={colorOpen} onClose={() => setColorOpen(false)} />
    </AppShell>
  );
}
