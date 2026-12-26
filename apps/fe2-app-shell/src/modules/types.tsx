// FeatureModule contract (design 2-3). FE3-FE7 each export one object matching
// this shape; the shell aggregates and registers them. Distributed via the in-app
// alias @spa/shell (no @dub/spa-shell package — theme5).
import type { ComponentType } from "react";
import type { identity } from "@dub/types";
import type { IconName } from "@dub/ui";

type PermissionKey = identity.PermissionKey;

export type FeatureModuleId = "events" | "tasks" | "calendar" | "notifications" | "chat" | "mail" | "usage" | "members" | "participation" | "driveshare" | "lp" | "hr" | "sponsor" | "goals" | "accounting" | "slackbot" | "teirei" | "sns" | "admin" | "commander";

export interface FeatureRoute {
  path: `/${string}`;
  lazy: () => Promise<{ Component: ComponentType }>;
  auth: "required" | "public";
  requiredPermissions?: PermissionKey[];
  children?: FeatureRoute[]; // nested delegation (e.g. FE4 tasks under FE3 /events/:eventId)
}

export interface NavEntry {
  label: string;
  path: string;
  icon: IconName;
  order: number;
  // Owning feature module id. Set by composition so the launcher can look up the
  // app's member-release status (see lib/releaseGate). Optional so unit tests may
  // build bare nav entries; when omitted the release gate treats the tile as
  // published (never accidentally greys a test fixture).
  appId?: FeatureModuleId;
  badgeSource?: () => number; // hook injection: FE5 useUnreadCount / FE6 useChatUnreadTotal
  // Permissions the viewer must hold for this launcher item to be shown (AND
  // semantics; omitted = visible to any authed user). The shell filters the
  // launcher by can() so e.g. the admin (ロール管理) tools appear for admins only,
  // matching each route's own requiredPermissions guard (defense in depth).
  requiredPermissions?: PermissionKey[];
  // Other paths that belong to THIS tile's app (e.g. タスク: its entry is /tasks, its views are
  // /me/tasks and /gantt). 最近開いた attributes a visit under any of them to this tile.
  aliasPaths?: string[];
  // Extra search terms for the command palette (e.g. 「ガント」 finds タスク).
  keywords?: string[];
}

export interface FeatureModule {
  id: FeatureModuleId;
  routes: FeatureRoute[];
  nav: NavEntry[];
  requiredPermissions?: PermissionKey[]; // applies to all module routes; fail-closed while /me loading
  headerWidget?: ComponentType; // e.g. FE5 NotificationBell
  // Where headerWidget sits in the header actions row. "trailing" (default) renders
  // it in the right-hand icon group (after the 9-dot AppLauncher) — the bell. "leading"
  // renders it BEFORE the AppLauncher — used by the gantt event switcher so the context
  // selector sits left of the 9-dot (GCP-style), while the bell stays right of it.
  headerWidgetPlacement?: "leading" | "trailing";
  homeWidget?: HomeWidget; // dashboard body a feature contributes to HomeScreen (design 2-1)
}

/** A feature-contributed dashboard card. FE2 owns the HomeScreen frame; each
 *  FE3–FE7 module may supply one body here (the comment on HomeScreen). The
 *  shell renders it inside a titled frame with a per-widget error boundary, so
 *  one failing widget never blanks the dashboard. `title` labels the frame;
 *  `Body` is mounted already wrapped in the feature's runtime Provider (see
 *  composition), so it may use the feature's own hooks. */
export interface HomeWidget {
  id: FeatureModuleId;
  title: string;
  Body: ComponentType;
}

/** Flattened route with module-level permissions merged in (shell-resolved). */
export interface ResolvedRoute {
  path: string;
  lazy: FeatureRoute["lazy"];
  auth: FeatureRoute["auth"];
  requiredPermissions: PermissionKey[];
  moduleId: FeatureModuleId;
}

export interface Registry {
  modules: FeatureModule[];
  nav: NavEntry[]; // sorted by order asc
  routes: ResolvedRoute[]; // flattened (children included)
  headerWidgets: ComponentType[]; // trailing widgets (right icon group, after the AppLauncher)
  leadingHeaderWidgets: ComponentType[]; // rendered BEFORE the AppLauncher (e.g. event switcher)
  homeWidgets: HomeWidget[]; // dashboard cards, in module registration order
}
