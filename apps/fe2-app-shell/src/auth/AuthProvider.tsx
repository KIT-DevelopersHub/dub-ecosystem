// Auth session + permission guards (design 2-3 / 6). Session comes from
// GET /api/v1/me (MeResponse). Permission gate is display-control only (server is
// authoritative); while /me is loading, can() is FALSE — fail-closed (design 6).
import { createContext, useContext, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { appRegistry, policy } from "@dub/types";
import type { gateway, identity } from "@dub/types";
import type { ApiClient } from "../lib/api-client.tsx";
import { queryKeys } from "../lib/queryKeys.tsx";

type MeResponse = gateway.MeResponse;
type PermissionKey = identity.PermissionKey;

export type AuthState =
  | { status: "loading" }
  | { status: "unauthenticated" }
  | { status: "authenticated"; me: MeResponse };

interface AuthContextValue {
  state: AuthState;
  can(p: PermissionKey): boolean;
  /** Per-app 無効/閲覧/編集 for every registered app (fail-closed 無効 while /me loads). */
  appLevel(appId: string): policy.AppAccessLevel;
  onUnauthenticated: () => void;
}

const AuthCtx = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  api,
  children,
  onUnauthenticated,
}: {
  api: ApiClient;
  children: ReactNode;
  onUnauthenticated?: () => void;
}): JSX.Element {
  const query = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.auth.me(),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const state: AuthState = query.isPending
    ? { status: "loading" }
    : query.data
      ? { status: "authenticated", me: query.data }
      : { status: "unauthenticated" };

  const value = useMemo<AuthContextValue>(() => {
    const perms = state.status === "authenticated" ? new Set<string>(state.me.permissions) : null;
    // Per-app level: derive locally from `permissions`, then overlay the server's map
    // (/me appAccess) where present. Both come from the same policy module over the same key
    // set, so they agree — the overlay makes the server authoritative, and the local base
    // covers an app registered in a shell that ships BEFORE the gateway redeploys (otherwise
    // that app would read 無効 for everyone). Fail-closed when unauthenticated.
    const levels: Record<string, policy.AppAccessLevel> | null =
      state.status === "authenticated"
        ? { ...policy.appAccessMap(state.me.permissions), ...(state.me.appAccess ?? {}) }
        : null;
    return {
      state,
      // fail-closed: false while loading / unauthenticated
      can: (p: PermissionKey) => perms?.has(p) ?? false,
      appLevel: (appId: string) => levels?.[appId] ?? policy.AppAccessLevel.None,
      onUnauthenticated: onUnauthenticated ?? (() => {}),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status, state.status === "authenticated" ? state.me : null, onUnauthenticated]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

function useAuthCtx(): AuthContextValue {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("Auth hooks must be used within <AuthProvider>");
  return ctx;
}

export function useAuth(): AuthState {
  return useAuthCtx().state;
}

export function usePermissions(): { can(p: PermissionKey): boolean } {
  const { can } = useAuthCtx();
  return { can };
}

/**
 * THE hook a feature uses to decide whether its write affordances are live.
 *
 * Returns the policy layer's capability flags for one app: `level` (無効/閲覧/編集), plus
 * `canView` / `canEdit` / `readOnly`. 閲覧 ⇒ `readOnly` is true, and every 保存/作成/削除
 * control in that app must be `disabled` — that is the flag the coordinator asked for, and
 * it is derived (never hand-listed), so a newly registered app is covered on day one.
 *
 * Fail-closed: everything false while /me loads and for an unknown app id. The server still
 * enforces the same levels (@dub/auth-client requireAppAccess) — this only shapes the UI.
 */
export function useAppCapability(appId: string): policy.AppCapability {
  const { appLevel } = useAuthCtx();
  const level = appLevel(appId);
  const canView = policy.levelAtLeast(level, policy.AppAccessLevel.View);
  const canEdit = level === policy.AppAccessLevel.Edit;
  return {
    appId,
    label: appRegistry.getApp(appId)?.label ?? appId,
    level,
    enabled: level !== policy.AppAccessLevel.None,
    canView,
    canEdit,
    readOnly: canView && !canEdit,
  };
}

/**
 * 書き込み affordance の唯一の判定口 — サーバの `requireAppAccess(app, "edit", { permission })`
 * と **同じ要求形** をそのまま受け取り、同じ policy モジュールで決める。
 *
 * `useAppCapability(app).canEdit` はアプリの 3 段階だけを見るので、サーバが AND で要求する
 * 詳細キー(運営メンバーの書き込みなら identity:admin)を取りこぼす。逆に別アプリの 編集
 * (例: ロール管理) を代わりに見てしまうと「ボタンは出るのに 403」になる。要求を1箇所で
 * 宣言してここに渡す形にすれば、UI と 403 が食い違わない。
 *
 * fail-closed: /me ロード中・未ログイン・未登録アプリは allowed=false。
 * `reason` は理由表示用 (app_disabled / read_only / missing_permission)。
 */
export function useAppEditAccess(
  appId: string,
  permission?: PermissionKey,
): policy.PolicyDecision & { label: string } {
  const { appLevel, can } = useAuthCtx();
  const level = appLevel(appId);
  const requirement: policy.PolicyRequirement = {
    app: appId,
    level: policy.AppAccessLevel.Edit,
    ...(permission ? { permission } : {}),
  };
  const requiredKeys = policy.requiredKeysFor(requirement);
  const label = appRegistry.getApp(appId)?.label ?? appId;
  // Decide over the SERVER-derived level (appLevel overlays /me appAccess) plus the extra
  // key, instead of re-deriving the level from the raw key list: same order of checks as
  // policy.decide (level first, then the 詳細 key).
  if (!appRegistry.getApp(appId)) {
    return { allowed: false, requiredKeys, missing: requiredKeys, reason: "unknown_app", level, label };
  }
  if (!policy.levelAtLeast(level, policy.AppAccessLevel.Edit)) {
    return {
      allowed: false,
      requiredKeys,
      missing: requiredKeys.filter((k) => !can(k)),
      reason: level === policy.AppAccessLevel.None ? "app_disabled" : "read_only",
      level,
      label,
    };
  }
  if (permission !== undefined && !can(permission)) {
    return { allowed: false, requiredKeys, missing: [permission], reason: "missing_permission", level, label };
  }
  return { allowed: true, requiredKeys, missing: [], level, label };
}

/**
 * @deprecated Use {@link useAppCapability} — it adds `level` / `readOnly` (the 閲覧 flag) and
 * reads the server-derived map. Kept as a thin alias so existing call sites keep compiling.
 */
export function useAppCan(appId: string): { canView: boolean; canEdit: boolean } {
  const { canView, canEdit } = useAppCapability(appId);
  return { canView, canEdit };
}

/** Returns the resolved MeResponse or throws when not authenticated. */
export function useRequireAuth(): MeResponse {
  const state = useAuth();
  if (state.status !== "authenticated") {
    throw new Error("useRequireAuth: not authenticated");
  }
  return state.me;
}

export function RequireAuth({
  children,
  loadingFallback = null,
}: {
  children: ReactNode;
  loadingFallback?: ReactNode;
}): JSX.Element {
  const { state, onUnauthenticated } = useAuthCtx();
  useEffect(() => {
    if (state.status === "unauthenticated") onUnauthenticated();
  }, [state.status, onUnauthenticated]);

  if (state.status === "loading") return <>{loadingFallback}</>;
  if (state.status === "unauthenticated") return <></>;
  return <>{children}</>;
}

export function RequirePermission({
  permission,
  fallback = null,
  children,
}: {
  permission: PermissionKey;
  fallback?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  const { can } = useAuthCtx();
  // fail-closed while loading (can() returns false)
  return can(permission) ? <>{children}</> : <>{fallback}</>;
}
