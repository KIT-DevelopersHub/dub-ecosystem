// Standalone dev harness. NOT part of the production surface (FE2 mounts adminModule
// into its own shell/router). Provides an in-memory navigation + a mock ResourceClient
// so the feature can be exercised in isolation (`pnpm --filter ./apps/fe7-admin-roster dev`).
//
// It mirrors FE2's router behaviour: routes are lazy (React.lazy + Suspense) and
// guarded by each route's `requiredPermissions` via RouteGuard.
import { Suspense, lazy, useMemo, useState, type ComponentType } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { gateway } from "@dub/types";
import { Button } from "@dub/ui";
import { RosterProvider } from "./providers/RosterProvider";
import { NavigationProvider, type Navigation } from "./providers/NavigationContext";
import { createMockClient } from "./api/mockClient";
import { createHttpClient } from "./api/httpClient";
import { routes, nav } from "./routes";
import type { FeatureRoute } from "./shell/contract";
import { usePermissions } from "./hooks/usePermissions";
import { RouteGuard } from "./components/RouteGuard";
import { MailRateLimitBanner } from "./components/MailRateLimitBanner";
import { Toaster } from "./ui/Toaster";

function matchRoute(path: string): { route: FeatureRoute; params: Record<string, string> } | null {
  for (const r of routes) {
    const rx = new RegExp("^" + r.path.replace(/:[^/]+/g, "([^/]+)") + "$");
    const m = path.match(rx);
    if (m) {
      const names = [...r.path.matchAll(/:([^/]+)/g)].map((x) => x[1]!);
      const params: Record<string, string> = {};
      names.forEach((n, i) => (params[n] = m[i + 1]!));
      return { route: r, params };
    }
  }
  return null;
}

const MOCK_ME: gateway.MeResponse = {
  user: { id: "user_alice", displayName: "Alice Admin", avatarUrl: null },
  orgId: "org_devhub",
  // mail:admin lets the harness exercise the Email Routing surfaces (roster sync,
  // address issue); chat:moderate lets it edit the メッセージ削除ポリシー section — the
  // mock admin role grants both in production too.
  //
  // app:admin:view/edit are REQUIRED now that write affordances go through the policy
  // layer (useCanAdminEdit = identity:admin AND 編集 on the 管理 app, same as the server's
  // requireAdminEdit). Production gets them from migration 0010; without them the harness
  // admin would silently render every admin screen read-only.
  permissions: [
    "identity:read",
    "identity:admin",
    "audit:read",
    "event:read",
    "mail:admin",
    "chat:moderate",
    "app:admin:view",
    "app:admin:edit",
    // 運営メンバー(members) の 編集 も必要: メール名簿の「運営メンバーと紐付け」は
    // member-service の requireMembersEdit (運営メンバー=編集 AND identity:admin) で守られて
    // いる。これが無いとハーネスでは紐付け列が「未設定」表示のままになる (本番は 0010 で付与)。
    "app:members:view",
    "app:members:edit",
  ],
  sessionExpiresAt: Date.now() + 3600_000,
};

// Harness-only: `?readonly=1` drops identity:admin so the read-only roster (no inline
// role edit / invite) can be exercised in a real browser without a live gateway.
function harnessMe(): gateway.MeResponse {
  const readonly = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("readonly") === "1";
  if (!readonly) return MOCK_ME;
  return { ...MOCK_ME, permissions: ["identity:read", "audit:read", "event:read"] };
}

function Sidebar({ navigate }: { navigate: (p: string) => void }) {
  const { canAll } = usePermissions();
  // NavEntry has no per-entry permissions (FE2 real shape); derive visibility from
  // the matching route's requiredPermissions.
  const permsOf = (path: string) => routes.find((r) => r.path === path)?.requiredPermissions ?? [];
  return (
    <nav style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 180 }}>
      {nav
        .filter((n) => canAll(permsOf(n.path)))
        .sort((a, b) => a.order - b.order)
        .map((n) => (
          <Button key={n.path} variant="secondary" onClick={() => navigate(n.path)} testId={`fe7-nav-${n.icon}`}>
            {n.label}
          </Button>
        ))}
    </nav>
  );
}

export function App() {
  // Default: in-memory mock so the harness runs offline. Set VITE_ROSTER_API_BASE
  // (e.g. "http://localhost:8787") to exercise the real fetch client against a
  // live/stub gateway — the same createHttpClient FE2 wires in production.
  const apiBase = import.meta.env.VITE_ROSTER_API_BASE as string | undefined;
  const me = useMemo(() => harnessMe(), []);
  // Dev-only: VITE_MOCK_LATENCY (ms) previews loading/skeleton states (FRONTEND_GUIDE §5).
  const latency = Number(import.meta.env.VITE_MOCK_LATENCY ?? 0);
  const client = useMemo(
    () => (apiBase ? createHttpClient({ baseUrl: apiBase }) : createMockClient({ me }, latency)),
    [apiBase, me, latency],
  );
  const qc = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
  const [path, setPath] = useState("/admin/users");

  const match = matchRoute(path);
  const navigation: Navigation = { params: match?.params ?? {}, navigate: setPath };

  // Keyed by route.path so navigating within the same route (e.g. a different
  // :userId) does not remount the lazy body.
  const Body: ComponentType | null = useMemo(
    () => (match ? lazy(() => match.route.lazy().then((m) => ({ default: m.Component }))) : null),
    [match?.route.path],
  );

  return (
    <QueryClientProvider client={qc}>
      <RosterProvider client={client} me={me}>
        <NavigationProvider value={navigation}>
          {/* Persistent rate-limit banner pinned to the top of the admin shell. */}
          <div style={{ padding: "24px 24px 0", fontFamily: "var(--dub-font-family-sans)" }} data-testid="fe7-shell-top">
            <MailRateLimitBanner />
          </div>
          <div style={{ display: "flex", gap: 24, padding: 24, fontFamily: "var(--dub-font-family-sans)" }}>
            <Sidebar navigate={setPath} />
            <main style={{ flex: 1 }} data-testid="fe7-main">
              {Body && match ? (
                <RouteGuard requiredPermissions={match.route.requiredPermissions ?? []}>
                  <Suspense fallback={<p>読み込み中…</p>}>
                    <Body />
                  </Suspense>
                </RouteGuard>
              ) : (
                <p>Not found: {path}</p>
              )}
            </main>
          </div>
          <Toaster />
        </NavigationProvider>
      </RosterProvider>
    </QueryClientProvider>
  );
}
