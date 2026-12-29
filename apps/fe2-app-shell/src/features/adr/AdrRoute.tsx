// /events/:eventId/adrs のルート。:eventId を読み、作成の可否（event:write）を画面へ渡す。
import { useParams } from "@tanstack/react-router";
import { useAuth, usePermissions } from "../../auth/AuthProvider.tsx";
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
