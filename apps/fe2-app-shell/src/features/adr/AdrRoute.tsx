// /events/:eventId/adrs のルート。:eventId を読み、作成の可否（event:write）を画面へ渡す。
import { useNavigate, useParams } from "@tanstack/react-router";
import { useAuth, usePermissions } from "../../auth/AuthProvider.tsx";
import { AdrDecidedPanel } from "./AdrDecidedPanel.tsx";
import { AdrListScreen } from "./AdrListScreen.tsx";

export function AdrRoute(): JSX.Element {
  const { eventId = "" } = useParams({ strict: false }) as { eventId?: string };
  const { can } = usePermissions();
  const viewer = useAdrViewer();
  return <AdrListScreen eventId={eventId} canCreate={can("event:write")} viewer={viewer} />;
}

/** 提出・確定の画面が使う、いまのユーザーの id と identity:admin の有無。 */
export function useAdrViewer(): { id: string; isIdentityAdmin: boolean } {
  const state = useAuth();
  const { can } = usePermissions();
  return { id: state.status === "authenticated" ? state.me.user.id : "", isIdentityAdmin: can("identity:admin") };
}

/** イベント詳細の下に足す「確定した決定記録」。eventId は :eventId から読む。 */
export function AdrDecidedSection(): JSX.Element | null {
  const { eventId = "" } = useParams({ strict: false }) as { eventId?: string };
  const navigate = useNavigate();
  if (!eventId) return null;
  return <AdrDecidedPanel eventId={eventId} onOpenAll={() => void navigate({ to: `/events/${eventId}/adrs` })} />;
}
